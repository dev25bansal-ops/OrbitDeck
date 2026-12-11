# Atlas 40 — unity-srd-viewer / tools / CI / deploy

Scope: `unity-srd-viewer/**` (C# scripts, EditMode tests, docs, ProjectSettings, scene/prefab structure), `tools/**`, `.github/workflows/**`, `deploy/**`, root `Dockerfile`, `docker-compose.yml`, `.dockerignore`, `renovate.json`, `.gitattributes`, `.gitignore`, `.hfignore`.

Enumerated files: **157** non-meta tracked files from `git ls-files` over the scope paths (excluding `*.meta`, the binary `satellite.glb` is counted as one file and summarised structurally, Unity `Library/`, and the gitignored Sony SRD plugin tree). Plus 3 modified-vs-HEAD root files (`.gitattributes`, `Dockerfile`, `docker-compose.yml`) which are still the same files. Breakdown:
- `.github/workflows`: 2
- `deploy`: 1
- root configs: 7 (`.dockerignore`, `.gitattributes`, `.gitignore`, `.hfignore`, `Dockerfile`, `docker-compose.yml`, `renovate.json`)
- `tools` (all subdirectories): 23
- `unity-srd-viewer` (non-meta): 124
  - runtime scripts + asmdefs + editor tooling: 50
  - EditMode tests + Tests.asmdef + Tests/README: 28
  - assets/scene/prefab/manifest/packages: 17
  - docs + launcher + TestResults XMLs + `.gitignore`: 7
  - `ProjectSettings`: 27 (meaningful keys read; the rest described structurally)

Working-tree state: `.gitattributes`, `Dockerfile`, `docker-compose.yml` are modified vs HEAD (diffs captured below); everything else in scope is tracked-unmodified. No untracked non-ignored files exist in scope (`git ls-files -o --exclude-standard` is empty), although the porcelain snapshot in the task brief lists many modified files outside my slice.

---

## Root / deploy / CI

### .github/workflows/ci.yml (798 lines) [tracked]
- Purpose: main OrbitDeck CI — typecheck/tests/build/parity/health gates for server, web, E2E, Docker, ML, compiled twin, archival/scenario tooling.
- Key exports/symbols (jobs): `server`, `web`, `health-report` (needs [server, web]), `web-e2e`, `docker-smoke`, `ml-parity`, `verify-compiled-twin`, `archival-and-provenance`.
- Contracts/invariants:
  - push branches `[master, main, develop]` (master added in QL-05 after CI ran green-by-absence), all PRs.
  - Node 22 everywhere; npm cache keyed on both `src/server/package-lock.json` and `src/web/package-lock.json`.
  - Server job: `tsc --noEmit` → single vitest run with `--coverage` + JSON reporter to `outputs/health/server-vitest.json` → upload artifact `health-server` (`if: always()`) → `npm run build` → dist-parity grep for `safeSecretEqual(registrationSecret, TOKEN_REGISTRATION_SECRET)` AND `Privileged role issuance disabled` in `dist/server/src/server.js` (SRV-C1 guard; fail-closed 403 must survive into dist).
  - Web job: `tsc -b`, `tsc -p tsconfig.tests.json`, `npm run lint` (warnings advisory, errors fail), `npm run test:json`, `npm run test:coverage`, stage `coverage-summary.json` to `outputs/health/web-coverage-summary.json`, byte-compare `../campaigns/pslv-c59.json` vs `src/data/pslv-c59.json` (paths are relative to `src/web` — A14/H4 fix), `npm run build`, `node ../../tools/generate_health.cjs --dist-only`, preload-set gate, bundle budget, asset budgets, upload artifact `health-web`.
  - Preload-set gate: resolves entry from `dist/index.html` (`assets/index-<hash>.js`), BFS over static imports of `dist/assets/*.js`, primary assertion is a FAIL-CLOSED raw/gzip byte budget (`RAW_BUDGET = 850000`, `GZIP_BUDGET = 280000`), secondary name list (three-vendor-, LineChart-, ReferenceLine-, html2canvas-, index.es-, ort.bundle) + no `.wasm` preloads. The whole node script is inside a single-quoted `node -e '...'`; a W59 guard requires `set +e`, explicit RC check, and a `case "$OUT" in *"Byte budget OK:"*` verdict-line check so broken quoting cannot be a silently inert gate (ci.yml:220-372).
  - Bundle budget: largest `dist/assets/index-*.js` ≤ 700 KB (ci.yml:379-400).
  - Asset budgets: `public/models/*.glb` ≤ 300 KiB, `*.onnx` ≤ 800 KiB (ci.yml:410-432).
  - health-report: downloads both artifacts, `node tools/generate_health.cjs --check` (freshness), `python tools/validate_issue_catalog.py`, `--self-test`, `--facts` (docs may not misquote health.json).
  - web-e2e: `PERF_ALLOW_DEGRADED_SKIP: '1'` acknowledging software-GL runners (1000 ms ceiling still asserted); `npm run e2e:ci`.
  - docker-smoke: builds both targets (`--target server`, `--target web`), boots server container with `NODE_ENV=production`, `JWT_SECRET=ci-docker-smoke-not-a-real-secret`, polls `/api/health` via `docker exec wget` 15×2 s.
  - ml-parity: `python tools/sync_onnx_to_public.py --check` BEFORE installing ML deps (setup-python provisioned first), then `train_on_real_data.py --subsystem ADCS --no-eval` must print `SKIP ADCS` (MLF-1 path anchoring), exit 0.
  - verify-compiled-twin: cmake configure with `-DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF` (documented descope, CMakeLists.txt:66-70); `./build/verify_twin`; `ctest -LE parity`; honesty step asserts `parity_golden.txt` absent (or prints notice if someone fabricates it) and greps `^#\s*tsHash\s*=` in `parity_golden_ts.txt`.
  - archival-and-provenance: `npx tsx ../scenarios/validate_archival_packs.ts`; `node tools/srd-protocol-check/harness.mjs --mock-host --timeout=60`; `--help`; then `build_processed --check`, `verify_ml_corpus`, `check_dataset_provenance` all `continue-on-error: true` (datasets/ absent on CI → red-by-absence unacceptable).
- Cross-refs: all gates listed above; consumed by PR checks; artifacts feed `docs/continuous-build/health.json`.
- Observations:
  - `verify-compiled-twin` relies on `cmake` apt package and `-j2`; G6 parity is explicitly NOT enforced — a green job must never be cited as parity evidence (ci.yml:639-648, 698-721).
  - `archival-and-provenance` installs `npm ci --ignore-scripts` for web but full `npm ci` for server; harness needs both trees because it loads `ws` from server node_modules and `socket.io-client` from web (ci.yml:763-769).
  - `web` coverage summary copy (`cp -f coverage/coverage-summary.json ...`) assumes `npm run test:coverage` wrote it; if vite config changes reporters, this fails loudly (good).
  - health-report `needs: [server, web]` means an earlier failure skips the docs gates entirely — a skipped gate is not a green gate.

### .github/workflows/srd-protocol.yml (324 lines) [tracked]
- Purpose: executable protocol gate for the Unity SRD viewer — runs the raw-ws harness and the mock-host self-test against a throwaway OrbitDeck server, no Unity/Sony/GPU involved.
- Key exports/symbols: workflow `SRD protocol + mock host`; single job `protocol`; steps: syntax-check `.mjs`, install server/web deps, prepare synthetic `.env` + balance JWT keypair, `harness.mjs`, `self-test.mjs`, restore.
- Contracts/invariants:
  - Triggers: push/PR path-gated to `unity-srd-viewer/**`, `tools/srd-protocol-check/**`, `tools/srd-mock-host/**`, `src/server/**`, `src/web/src/types/satellite.ts`; `workflow_dispatch`.
  - Job env (synthetic, non-secret CI credentials): `NODE_ENV=development`, `LOG_LEVEL=info`, `JWT_SECRET`, `TOKEN_REGISTRATION_SECRET`, `ALLOW_GUEST=false`, `TRUST_PROXY_HOPS=1`, `TWIN_RUNTIME=js-fallback` (names only; values are throwaway CI strings in workflow).
  - FRESH-CLONE-1 key guard: NEITHER half is committed — `jwt_public.pem` is gitignored exactly like `jwt_private.pem` (root `.gitignore` `*.pem` + `keys/`; `src/server/keys/` tracks only .gitignore/README.md/rotate-keys.sh), so a fresh checkout is BALANCED-ABSENT and the half-pair guard (auth.ts) cannot fire. Defensively the workflow deletes any orphan `jwt_public.pem` if somehow present (balanced-absent → HS256 dev default; the harness forces NODE_ENV=development so isTest=false and the guard would fire), and its `if: always()` restore `git checkout` is a tolerated no-op — nothing tracked to restore.
  - The synthetic `.env` is generated from the SAME job-level env values so file and process.env agree byte-for-byte (dotenv does not override existing env vars; a mismatch would 403 the mint).
  - Safety: refuses to overwrite an existing `src/server/.env` (would mean a leaked real secret); `set -euo pipefail`.
  - Unity compile + EditMode tests are explicitly NOT in CI — requires a self-hosted `unity-srd` Windows runner (documented gap, srd-protocol.yml:26-41).
- Cross-refs: `tools/srd-protocol-check/harness.mjs`, `tools/srd-mock-host/self-test.mjs`; server routes `/api/auth/token`, `/api/rooms`, `/api/health`.
- Observations:
  - Header says `node-version: 20` "matches ci.yml EXACTLY" but ci.yml uses Node 22 throughout (ci.yml:37,117,463,515,754 vs srd-protocol.yml:190 and comment :113-115) — stale comment / version drift risk (srd-protocol.yml:113-115,190).
  - The harness runs with a 10-min step timeout but its own default watchdog is 120 s; on CI the harness takes ~80-110 s including a ~60 s observation window (25 s pingInterval + 20 s pingTimeout + 15 s grace) — headroom is thin if server boot slows.

### deploy/nginx.conf (351 lines) [tracked]
- Purpose: nginx front for the compose `web` service — serves the Vite bundle, proxies `/api/`, `/socket.io/`, `/.well-known/jwks.json`, `/metrics` to `server:4000`, with TLS + security headers.
- Key exports/symbols: two `server` blocks — 443 TLS (HTTP/2, HSTS, CSP) and 80 DEMO-ONLY plaintext (no HSTS); `map $http_upgrade $connection_upgrade`; locations `/assets/` (immutable 30 d), `= /index.html` (no-cache), `/models/` (1 d, explicit MIME for onnx/glb/wasm), `/`, `= /api` 308 → `/api/`, `/api/`, `= /.well-known/jwks.json`, `= /metrics` (allow loopback + RFC1918, deny all), `/socket.io/` (upgrade + 86400 s read/send timeouts).
- Contracts/invariants:
  - nginx `add_header` does not merge across levels: every location that sets Cache-Control re-declares the full header set; a new location must re-declare too (nginx.conf:60-78).
  - CSP mirrors server `CSP_DIRECTIVES`; parity enforced by `src/web/tests/unit/nginxCspParity.test.ts` (nginx.conf:68-78). CSP allows `wasm-unsafe-eval`, blob workers, NOAA SWPC + wheretheiss API, NASA images.
  - `/metrics` allowlist: 127.0.0.1, 10/8, 172.16/12, 192.168/16 — public clients get 403.
  - `/models/` is NOT immutable (URLs stable across retrains; `sync_onnx_to_public.py` overwrites in place) — max-age 86400 instead (nginx.conf:130-140).
  - `client_max_body_size 128k` sits above the API's 96 kb scoped / 16 kb global JSON limits so express still produces typed 413s.
- Cross-refs: `Dockerfile` web target copies this to `/etc/nginx/conf.d/default.conf`; `docker-compose.yml` maps 8443:443 by default and 8080:80 only on the profile-gated `web-demo` service; `src/web/tests/unit/nginxCspParity.test.ts`.
- Observations:
  - The :80 demo block duplicates the entire location tree; a fix applied only to :443 silently leaves :80 stale (nginx.conf:245-351). Compose publishes :80 only under `--profile demo` (8080, profile-gated `web-demo`) — the "DEMO-ONLY, do not publish this port" warning depends on the operator reading it (nginx.conf:245-248, docker-compose.yml:141-146).
  - Header comment references `server.ts:280/281` and `:2143`, `:4389` line numbers — drift-prone citations.

### Dockerfile (123 lines) [modified]
- Purpose: multi-stage build producing two targets — `server` (node:22-alpine running `dist/server/src/server.js` on :4000) and `web` (nginx:1.27-alpine serving the Vite bundle + self-signed TLS cert).
- Key exports/symbols: stages `web-build`, `server-deps`, `server-build`, targets `server`, `web`.
- Contracts/invariants:
  - Server build mirrors repo layout `/repo/src/server` + `/repo/src/shared` because tsconfig `rootDir: ".."` and `"../shared/**/*.ts"` include; FULL dist (server/ + shared/) must ship or boot crashes with module-not-found (Dockerfile:18-26, 86-90).
  - `node_modules` from a separate `--omit=dev` stage; `USER node`; `HEALTHCHECK` uses busybox wget against `/api/health` (liveness-only, start_period 15 s covers cold boot, not cache warm).
  - JWT_SECRET / TOKEN_REGISTRATION_SECRET deliberately empty in the image; server fail-closes at boot without them; `src/server/keys/` deliberately not copied (Dockerfile:73-78, 92-94).
  - Working-tree change (diff vs HEAD): adds `ARG VITE_PILOT_CONTACT_EMAIL=""` before `RUN npm run build` in web-build — public Vite input, never a secret. (Dockerfile:48-49)
  - `web` target generates a self-signed cert (`CN=orbitdeck.local`, SAN localhost/orbitdeck.local/127.0.0.1, 10-year) at build time because the TLS listener needs a cert at config-load time (K7-03).
- Cross-refs: `docker-smoke` CI job builds both targets and boots the server; `docker-compose.yml` passes `VITE_PILOT_CONTACT_EMAIL` build arg; `deploy/nginx.conf`.
- Observations:
  - `EXPOSE 80`/`443` on the web target; TLS cert is baked into the image — anyone shipping this image publicly must mount a real chain or accept the self-signed cert (Dockerfile:108-120).
  - Datasets/models are not in any image; disk-backed endpoints degrade gracefully — `/api/health` never 503s for a cold cache (Dockerfile:28-32).

### docker-compose.yml (137 lines) [modified]
- Purpose: two-service compose stack (web nginx + server node) plus optional redis under profile `full`.
- Key exports/symbols: services `server`, `web`, `redis` (profiles: ["full"]); volume `orbitdeck-data`.
- Contracts/invariants:
  - `TOKEN_REGISTRATION_SECRET: ${TOKEN_REGISTRATION_SECRET:?...}` — compose refuses to start without it (fail fast vs silently disabling privileged issuance).
  - `ORBITDECK_DATA_DIR: /repo/data` must equal the named-volume mount path or persistence silently lands in an unwritable `/data` under the unprivileged `node` user (S1-1 comment, compose:83-91).
  - Server is NOT host-published (A14/M1); only nginx :8443 is by default (:8080 only under `--profile demo`).
  - `web` waits on `server: service_healthy` (A14/L10).
  - Working-tree change: adds `args: VITE_PILOT_CONTACT_EMAIL: "${VITE_PILOT_CONTACT_EMAIL:-}"` to the web build (compose:108-110).
- Cross-refs: Dockerfile targets; deploy/nginx.conf; CI `docker-smoke` uses raw `docker build`, not compose.
- Observations:
  - No compose-level healthcheck for `web`; a broken nginx config surfaces only at request time.
  - Comment promises `docker compose --profile full up` with `REDIS_URL` — redis has no volume and `--save "" --appendonly no`, so sessions are deliberately ephemeral (compose:127-134).

### .dockerignore (53 lines) [tracked]
- Purpose: keep build context free of node_modules, dist, datasets (36 GB), vault, secrets, CI/docs scratch.
- Key exports/symbols: exclusion patterns; includes `**/node_modules`, `**/dist`, `datasets/`, `data/`, `OrbitDeckVault/`, `src/server/keys/`, `.env*`, `.github`, `tools/`, `outputs/`, `research/`, `*.pdf`.
- Contracts/invariants: any locally provisioned JWT key material under `src/server/keys/` (neither half is committed) must never enter a layer; no build stage reads the vault (copy-vault-docs.mjs removed in e6272187).
- Cross-refs: Dockerfile.
- Observations: `tools/` is excluded — so a Dockerfile stage that later needs a tools/ script would break; currently none does.

### renovate.json (12 lines) [tracked]
- Purpose: Renovate dependency-update policy.
- Key exports/symbols: extends `config:recommended`, `:semanticCommits`; `rangeStrategy: bump`; groups web/server minor+patch; major bumps require dashboard approval (three/R3F/onnxruntime release-sensitive); `vulnerabilityAlerts` + `osvVulnerabilityAlerts`.
- Contracts/invariants: major bumps are never auto-merged.
- Cross-refs: package.json files under src/web, src/server.

### .gitattributes (43 lines) [modified]
- Purpose: line-ending normalization + binary declarations.
- Key exports/symbols: `* text=auto`; `binary` for glb/gltf/png/jpg/jpeg/gif/webp/mp4/ico/woff/woff2/zip; `text eol=crlf` for bat/cmd; `text eol=lf` for md/ts/tsx/json/yaml/yml/css.
- Working-tree change: adds `*.mp4 binary` (previously an mp4 would be text-normalized).
- Contracts/invariants: a CRLF pass through a `.glb` corrupts it — binary pins are load-bearing for asset gates.
- Cross-refs: assets pipeline (tools/blender build_satellite.py output).

### .gitignore (118 lines) [tracked]
- Purpose: repo-wide ignore rules with heavy commentary explaining each anchored pattern.
- Key exports/symbols: excludes `.env`, `src/server/.env`, `datasets/`, `/data/` (root-anchored), `/outputs/`, `*.pem`, `keys/` (safe only because only `src/server/keys` exists; `.gitignore` inside ignores jwt_private.pem/jwt_public.pem/jwks.json and re-includes only README.md/rotate-keys.sh), CMake twin build dirs, Unity scratch dirs (`tmp-unity/` etc.), agent scratch (`.mimosa/`, `.research/`, `.audit-120/`, `.push-sweep/`, `.zcode`).
- Contracts/invariants: patterns are deliberately anchored — an unanchored `data/` previously swallowed `src/web/src/data` and broke fresh checkouts (W61/W47 note, .gitignore:26-30).
- Cross-refs: CI (missing files on clean checkout cause red-by-absence); `hf_push_public.sh`.

### .hfignore (85 lines) [tracked]
- Purpose: Hugging Face upload exclusion contract — human-readable, NOT read automatically by `huggingface_hub`; must stay in sync with `tools/hf_push_public.sh`.
- Key exports/symbols: excludes secrets/keys (`**/*.pem`, env files), datasets/, confidential business material (OrbitDeckVault, vault-snapshot, docs/audits, research, ISSUES catalogs, pricing), node_modules, Unity Library/Builds/Logs/obj/TestResults, agent scratch, logs.
- Contracts/invariants: ESA-ADB carries NO licence and may not be redistributed; the live RS256 private key and real `.env` must never publish.
- Cross-refs: `tools/hf_push_public.sh` (its EXCLUDES array mirrors this file).
- Observations: `docs/pricing.md` is excluded here; a pricing doc that moves path escapes the list (and the script's hard-coded array) without any test failing.---

## tools/ (root)

### tools/build_processed.py (518 lines) [tracked]
- Purpose: build derived artifacts in `datasets/processed/` from `datasets/raw/` + `data/` state; `--check` mode recomputes into a tempdir and diffs (exit 1 on drift).
- Key exports/symbols: `find_repo_root()` (honours `ORBITDECK_ROOT`), `build_opssat()`, `build_telemanom()`, `build_parquet_audit()`, `build_esa_status()`, `build_federated_audit()`, `build_scenario_packs_status()`, `build_all()`, `main()`.
- Contracts/invariants:
  - License discipline: only CC BY 4.0 OPSSAT-AD + public Telemanom are DERIVED; ESA-ADB inventoried (sizes/counts) but never converted (pickle refused elsewhere — `convert_esaadb.py` C5).
  - NaN discipline: chunked moments divide by the NON-NaN count (`valid_n`), report `value_nan_rows`, and an all-NaN column yields `value_min/value_max = None` rather than NaN/inf in JSON (build_processed.py:117-153).
  - Atomic artifact writes: tmp + `os.replace` (K7-27) so a mid-write crash cannot truncate an earlier artifact.
  - `federated-global.json` is live learned state: audit it, never overwrite (build_processed.py:376-379).
  - `data/scenario-packs/` empty is correct steady state; the script never seeds it.
  - `--check` ignores `generatedAt` in manifest.json and README bodies (timestamped), compares JSON content otherwise.
- Cross-refs: CI archival job runs `--check` `continue-on-error: true`; `check_dataset_provenance.py::PROCESSED_DERIVATIONS` maps each artifact to a parent dataset id; tests `tools/test_build_processed_atomic.py`, `tools/tests/test_build_processed_nan.py`.
- Observations:
  - `build_all()` recomputes `build_parquet_audit()` and `build_esa_status()` twice (manifest + separate artifact) — inconsistent snapshots if the tree changes mid-build; harmless but doubled I/O (build_processed.py:421-430).
  - Manifest key `"license Discipline"` (with a space) is an odd JSON key a consumer might mistype (build_processed.py:424).

### tools/fetch_datasets.py (200 lines) [tracked]
- Purpose: idempotent dataset fetcher/verifier for OPSSAT-AD, Telemanom, ESA-ADB (+ HF mirror listing), with retry/backoff and byte verification.
- Key exports/symbols: `CANONICAL` (dest, url, md5-or-sha256, bytes, license), `HF_MIRRORS`, `verify()`, `fetch()` (injectable `backoff_sleep`), `main()`; `--check`, `--include-hf`.
- Contracts/invariants:
  - A present digest-less file passes only if its exact published byte size matches; a md5 takes precedence; post-download re-verification turns a mismatch into a GAP, never "ok, verify later" (fetch_datasets.py:91-110, 176-182).
  - `fetch()` writes `.part` then `os.replace`; retries `FETCH_MAX_ATTEMPTS = 4` with exponential backoff 2/4/8 s; 60 s socket timeout.
  - OPS-SAT case imagery (CC BY-NC-SA conflict) is never fetched here.
- Cross-refs: CI never runs it (datasets absent); `tools/tests/test_fetch_datasets.py` mocks `urlopen`.
- Observations: GOCE (4.71B rows) intentionally excluded; only printed as a note under `--include-hf` (fetch_datasets.py:185-196).

### tools/check_dataset_provenance.py (208 lines) [tracked]
- Purpose: enforce `datasets/provenance.yaml` as a gate — shape, path existence, footprint coverage, known roles, license presence, duplicate-bytes claim.
- Key exports/symbols: `KNOWN_ROLES`, `EXEMPT`, `PROCESSED_DERIVATIONS`, `main()`; `--json`, `--datasets`; exit non-zero on errors, 2 if PyYAML missing.
- Contracts/invariants:
  - Every file under `datasets/` must be covered by some dataset's `files:` list or be a declared derived artifact; empty directories count as unregistered footprints.
  - The documented `opssat_segments.csv` duplicate is verified byte-identical when both copies exist.
  - Roles are allowlisted (`ml-training`, `ml-evaluation`, `telemetry-streaming`, `reference-only`, `build-input`, `packaging`).
- Cross-refs: CI archival job (`continue-on-error: true`); `build_processed.py` writes the derived artifacts it maps.

### tools/check_vault_links.py (130 lines) [tracked]
- Purpose: resolve every internal link in `OrbitDeckVault/` — Obsidian wiki links and markdown links; exit 1 on any broken link.
- Key exports/symbols: `WIKI_LINK`, `MD_LINK`, `FENCE`, `INLINE_CODE`, `strip_code()`, `is_external()`, `main()`; `--vault`, `--json`, `--quiet`.
- Contracts/invariants: links inside fenced/inline code are ignored; external schemes ignored; wiki links resolve by casefolded basename (Obsidian semantics); markdown links resolve relative to the containing file; `.obsidian` excluded.
- Cross-refs: not wired into CI (`ci.yml` never runs it) — manual gate only.
- Observations:
  - Not present in any workflow — a vault with broken internal links ships green (check_vault_links.py docstring says "usable as a CI gate", but nothing invokes it).
  - Markdown link targets with URL-encoded spaces (`%20`) would fail `exists()` (no unquoting) — unverified edge case.

### tools/sync_onnx_to_public.py (208 lines) [tracked]
- Purpose: A12/H1 evidence chain — copy `src/models/ml/onnx/*.onnx` to `src/web/public/models/onnx/`, record `{file, bytes, sha256}` per detector in `mlTrainedModelsMetadata.json` under `onnx.deployedDigests`; `--check` is a read-only CI gate.
- Key exports/symbols: `find_repo_root()`, `source_files()`, `subsystem_for_file()`, `sync(check_only)`, `main()`.
- Contracts/invariants:
  - `--check` NEVER writes; fails on missing deployed copy, size mismatch, sha mismatch, or metadata digest mismatch.
  - Sync path is atomic (K7-26): copy to `.part`, verify size+sha256 on temp, `os.replace`; metadata JSON also tmp+replace (K7-27).
  - Metadata JSON is edited only through this script or the training pipeline — never by hand.
- Cross-refs: CI `ml-parity` job runs `--check` before installing ML deps; test `tools/test_sync_atomicity.py`.
- Observations: `subsystem_for_file` falls back to an upper-cased filename stem when metadata lacks a matching `onnx[<sub>].path` — a renamed detector file would record a digest under a fabricated subsystem key without failing (sync_onnx_to_public.py:69-81).

### tools/verify_ml_corpus.py (276 lines) [tracked]
- Purpose: verify declared Telemanom channel statistics/scaler constants against the .npy/.csv files on disk; read-only.
- Key exports/symbols: `resolve()`, `featurize()` (mirror of `train_on_real_data.py:featurize`), `decimate_chunk_mean()` (MLF-7 mirror), `main()`; constants `MAX_FEATURES=26`, `MAX_ROWS_PER_CHANNEL=4000`, `OPS_SAT_DECIMATE_TARGET=20000`, `SCALER_MEAN_TOL=1e-6`.
- Contracts/invariants:
  - Six gates feed the exit code: row counts (sourceRows vs disk), decimated length (`rows`), no non-finite values, feature width 26, scaler means to 1e-6 with padded slots 18..25 = (mean 0, scale 1), 26-wide scaler vectors; `trainingSamples == recomputed X.shape[0]`.
  - `allow_pickle=False` is a deliberate refusal: a planted object-array .npy must become a problem line, not a traceback.
  - CWD-independent via `ORBITDECK_ROOT` or script-relative root.
- Cross-refs: CI archival job (`continue-on-error: true`); `tools/tests/test_verify_ml_corpus_gating.py` pins all four fixed defect classes.
- Observations: `featurize()`/`decimate_chunk_mean()` are hand-mirrored copies of the trainer's functions — any trainer change without a matching mirror edit silently changes the recomputation (the test would fail loudly only if the corpus is present, which CI does not have).

### tools/validate_issue_catalog.py (673 lines) [tracked]
- Purpose: validate the root issue catalog's inventory structure, and with `--facts`/`--self-test` gate live docs' numeric claims against the generated `health.json`.
- Key exports/symbols: `validate()`, `check_facts()`, `check_line()`, `self_test_facts()`, `DocHistoryBudget`, `expected_for()`, `main()`; constants `EXPECTED_ACTIVE` (BUG 1-6, PERF 1-12, SEC 1-10, QL 1-5, ARCH 1-4, TD 1-4), `EXPECTED_RETIRED = {BUG-18, ARCH-05}`, `LIVE_DOCS` (README.md, src/web/README.md, docs/installation.md, docs/technical-stack.md, docs/salient-features.md), `CLAIM_PATTERNS` (tests/files/specs/KB/B/KiB/lines), `POLICY_LEAD_CHARS=16`, `HISTORY_MARK='health:history'`.
- Contracts/invariants:
  - Exactly one RETIRED section; unreconciled inventory IDs must be defined there; duplicate/orphan issue definitions fail; the `outputs/` near-copy must fire the dedicated "ORPHAN COPY — do not trust" guard.
  - `--facts`: a countable claim must (a) equal health.json's measured value, (b) sit in policy lead context (budget/limit/cap/threshold/≤…), or (c) carry the document's ONE `health:history` marker within 16 chars. No date-based exemption. Schema must be 3.
  - Scope limit (K7-08): counts and sizes ONLY — blind to physics/ML vocabulary, non-allowlisted docs.
- Cross-refs: CI health-report job (`--self-test`, `--facts`, plain validate); `tools/generate_health.cjs` produces the schema-3 file; `tools/tests/test_validate_issue_catalog_orphan.py`.
- Observations:
  - `LIVE_DOCS` is a hard-coded five-entry allow-list — any new user-facing doc is invisible to the fact gate until someone adds it (validate_issue_catalog.py:235-241).
  - The `--facts` self-test is thorough (line fixtures + real entry-point wiring + budget unit test) — this gate is unusually well-tested for a doc checker.

### tools/generate_health.cjs (369 lines) [tracked]
- Purpose: compose `docs/continuous-build/health.json` (schema 3) from real artifacts; `--check` freshness gate, `--stdout`, `--dist-only`, default `--write`.
- Key exports/symbols: `vitestCounts()`, `distChunks(writeMirror)`, `coveragePcts()`, `e2eCounts()`, `e2eLastRun()`, `largestUnder()`, `generate()`, `main()`; `IGNORE = {ts, gitCommit}`, `IGNORE_PREFIXES = ['e2e.lastLocalRun']`.
- Contracts/invariants:
  - Never runs test suites — composes evidence from `outputs/health/*.json`, `src/web/dist/assets/*`, coverage summary, git statics.
  - Read-only modes (`--check`, `--stdout`) must never write the mirror (K7-15).
  - `--check` fails fast when no coverage evidence exists (K7-14) — absent coverage cannot read green.
  - `e2e.lastLocalRun` and its leaves are ignored in the diff (gitignored `.last-run.json`, absent on clean CI — WAVE-4 / W68).
  - `e2e.testDeclarations` is a static proxy (regex over spec files, excluding `test.describe|skip|todo` and comment lines), explicitly "upper bound, never a pass/fail signal" (K7-28).
- Cross-refs: ci.yml server/web/health-report jobs; `validate_issue_catalog.py --facts`.
- Observations:
  - `serverTsLines` counts lines of `src/server/src/server.ts` — a file other agents edit constantly; every edit requires a health.json regeneration or the freshness gate fails (intentional chicken-and-egg, but a merge-conflict magnet with a second concurrent agent).
  - `entryChunkBytes` is the LARGEST `index-*.js`, not the HTML-resolved true entry — the ci.yml preload gate uses the HTML-resolved entry instead; the two "entry" notions differ (generate_health.cjs:93-97 vs ci.yml:259-263).

### tools/ensure_health_dir.cjs (12 lines) [tracked]
- Purpose: create `outputs/health/` before vitest JSON reporters run (Windows-safe, no `mkdir -p`).
- Key exports/symbols: none (top-level `mkdirSync`); prints `ok <dir>`.
- Contracts/invariants: directory is gitignored; CI server job calls it before `vitest`.
- Cross-refs: ci.yml:65.

### tools/vacuityProbe.mjs (283 lines) [tracked]
- Purpose: canonical vacuity probe — for every test file in BOTH suite trees (`src/web/tests/unit` AND the `src/`-colocated suites, widened 2026-12-10 after classification), flags `vi.spyOn` mocks never asserted to have been called, and `it/test` blocks with no `expect()` (directly or via a local expect()-calling helper). Read-only scan; wired as an enforced gate 2026-12-10 (was unenforced: printed findings, always exited 0, referenced by no script, test or CI step).
- Key exports/symbols: `TREES` (tools/vacuityProbe.mjs:102-105) — `tests/unit` + `src/` colocated, each collected dynamically (`collectTestFiles`, :88-100), replacing the original frozen 30-file list; two scans; prints `NO-ASSERT` / `CHECK` / vacuous blocks and a `vacuityProbe: PASS` verdict on a clean tree.
- Contracts/invariants: read-only; exits 1 when either the unasserted-named-spy count or the vacuous-body count is non-zero, and 2 when an audited directory is missing — a green exit is the gate, not the printed text (vacuityProbe.mjs:13-14). A named spy counts as call-asserted when its calls are asserted via `expect(<name>).toHaveBeenCalled*`, when its recorded calls/results are read (`.mock.calls` / `.mock.results`, class A direct-mock), when it is passed to a helper that reads a parameter's `.mock.calls` (class B helper-parameter), or via class B′ counter/capture assertion (`counterAsserted`, :144-166); a named spy on an environment target (console.* / Math.random / Date.now / Date.prototype.get*) is class C — reported `[env-stub]` and counted, never a problem (`isEnvironmentTarget`, :108-115); inline (unassigned) spies stay CHECK-only. `it.each`/`test.each` bodies are scanned too (:66-67).
- Cross-refs: `npm run test:vacuity` (`src/web/package.json:15`) runs this file directly; `src/web/tests/unit/vacuityProbe.test.ts` shells it under the standard suite, so CI's whole-suite `test:json`/`test:coverage` runs fail on findings (no ci.yml edit needed).
- Observations:
  - Scope widened 2026-12-10 to BOTH trees (`tests/unit` + `src/`-colocated, `TREES` at tools/vacuityProbe.mjs:102-105; verdict line `:269-270`): the naive `expect(spy).toHaveBeenCalled*`-only criterion produced 39 candidate flags across the 247 colocated files (104 named spies); every one was read in context and classified (classes A/B/B′/C in the probe header, :23-59) with ZERO genuine findings — no unasserted spy-as-subject, no vacuous body (4,127 matched it/test parts plus all 22 colocated `it.each` bodies carry an expect). Environment stubs (console/Math.random/Date clock pins) are recognised under class C rather than flagged. Residual limit unchanged: file-level regex scan — it does not prove an asserted spy was asserted in the same test that created it.

### tools/hf_push_public.sh (116 lines) [tracked]
- Purpose: safe Hugging Face publish — uploads only a deliberately-public subset; refuses when a known-secret path is git-tracked or ESA-ADB bytes are tracked.
- Key exports/symbols: `--repo`, `--type model|dataset|space`, `--dry-run`, `--yes-confirmed`; `EXCLUDES` array mirroring `.hfignore`.
- Contracts/invariants:
  - `hf upload` does NOT read .gitignore/.hfignore — the `--exclude` args are the only protection (hf_push_public.sh:111-114).
  - Fatal (exit 3) if `src/server/keys/jwt_private.pem`, `src/server/.env`, or `datasets/raw/esa_adb` is git-TRACKED.
  - Requires `--yes-confirmed` for a real upload (exit 5); requires `hf auth whoami` (exit 4).
- Cross-refs: `.hfignore` (keep in sync — stated in both files' headers).
- Observations: `--dry-run` previews via a separate regex grep, not the same `EXCLUDES` array — the two exclusion lists can drift and the preview would lie (hf_push_public.sh:98-103 vs 43-61).

### tools/test_build_processed_atomic.py (148 lines) [tracked]
- Purpose: defect-audit test — a mid-build crash must not truncate an earlier artifact (K7-27 atomic write).
- Key exports/symbols: `minimal_raw` fixture; `test_midbuild_failure_preserves_previous_complete_artifact`.
- Contracts/invariants: monkeypatches `json.dump` to crash on the 2nd call with a half-written body; asserts every final-path artifact still parses as JSON; rebuild leaves no `.tmp`.
- Cross-refs: imports `tools/build_processed.py` by file path.
- Observations: the seed assertion `bp.build_all() == sorted(bp.build_all()) or True` is a no-op tautology (test_build_processed_atomic.py:88) — it runs build_all twice and the comparison is always true.

### tools/test_sync_atomicity.py (178 lines) [tracked]
- Purpose: defect-audit test — a mid-copy failure must not leave a truncated deployed `.onnx` at the destination (K7-26 atomic copy).
- Key exports/symbols: `sync_env` fixture; `test_midcopy_failure_does_not_leave_corrupt_deployed_copy`, `test_successful_sync_is_atomic_and_verified`, `test_check_only_detects_truncated_deployed_copy`.
- Contracts/invariants: simulated crash truncates the `.part` temp (post-fix) not `dst`; prior complete payload survives; no stray temp; metadata must NOT record `deployedDigests` after a failed sync.
- Cross-refs: imports `tools/sync_onnx_to_public.py` by path.

### tools/tests/test_build_processed_nan.py (200 lines) [tracked]
- Purpose: K7-series NaN-behavior test for `build_processed.py` — moments divide by valid count; all-NaN yields None, not NaN/inf.
- Key exports/symbols: `test_chunk_with_all_normal_values`, `test_chunk_with_single_nan`, `test_chunk_with_all_nan_values`, `test_var_calculation_with_nan`.
- Contracts/invariants: requires the real corpus at `datasets/raw/opssat_ad_full/segments.csv` (asserts existence — fails on a clean checkout without datasets).
- Cross-refs: `tools/build_processed.py`.
- Observations: the first three tests are standalone pandas-behavior demos that would pass even if `build_processed.py` regressed; only `test_var_calculation_with_nan` drives the module. The file also self-runs when executed as `__main__`.

### tools/tests/test_fetch_datasets.py (114 lines) [tracked]
- Purpose: verify `verify()` size/digest semantics and `fetch()` retry/backoff/atomicity; all network mocked.
- Key exports/symbols: `FakeResponse`, `test_verify_digestless_truncated_file_fails`, `test_verify_md5_mismatch_fails`, `test_verify_missing_file_fails`, `test_fetch_retries_with_exponential_backoff_then_succeeds`, `test_fetch_exhausts_retries_and_raises`, `test_fetch_success_first_try_no_backoff`.
- Contracts/invariants: backoff must be `[2.0, 4.0]`; 60 s timeout bounded; no `.part` remnant after success or failure.
- Cross-refs: `tools/fetch_datasets.py`.

### tools/tests/test_validate_issue_catalog_orphan.py (80 lines) [tracked]
- Purpose: pin that `ORPHAN_COPY` resolves under `outputs/` (pre-fix it pointed at nonexistent `tools/`, making the guard dead code).
- Key exports/symbols: `vic` fixture; `test_orphan_copy_points_at_outputs`, `test_root_catalog_is_default_and_distinct_from_orphan`, `test_guard_message_mentions_outputs`, `test_validate_real_orphan_fires_guard` (skips when the gitignored orphan is absent).
- Cross-refs: `tools/validate_issue_catalog.py`.

### tools/tests/test_verify_ml_corpus_gating.py (169 lines) [tracked]
- Purpose: pin four fixed defect classes in `verify_ml_corpus.py` — CWD crash, dead scaler gate, NaN blindness, unhandled pickle.
- Key exports/symbols: `_build_env`, `_load_module`, `_finish_env`, `_run_inproc`; tests `test_clean_corpus_exits_zero`, `test_scaler_drift_now_fails`, `test_nan_channel_now_fails`, `test_training_samples_drift_now_fails`, `test_pickle_payload_reported_not_traceback`, `test_cli_is_cwd_independent`.
- Contracts/invariants: clean env must exit 0 for real (metadata computed from the module's own mirrors); plants an object-dtype .npy as attack input and never loads it with `allow_pickle=True`.
- Cross-refs: `tools/verify_ml_corpus.py`.

### tools/srd-mock-host/README.md (230 lines) [tracked]
- Purpose: operator guide for the scripted mock host — what it does, flags, scenarios (`demo`/`nominal`/`selftest`), rate budget (130 events/10 s; 10 Hz uses ~77%), pairing with the Unity viewer, honest limits.
- Key exports/symbols: flags table; scenario descriptions of four faults (RW2_BEARING_DEGRADATION, STAR_TRACKER_LOCK_LOSS, PROPULSION_OVERPRESSURE, BATTERY_CELL2_THERMAL_RUNAWAY) with values mirrored from `physicsEngine.ts`.
- Contracts/invariants: a trainee cannot join an instructor-less room (`NO_INSTRUCTOR`); a room with a live console instructor rejects the mock with `ROOM_HAS_INSTRUCTOR`; the mock ignores `host_command` (honest limit — commands execute nowhere); state ~3.5 KB, under the 256 KB/256-key caps.
- Cross-refs: `mock-host.mjs`, `self-test.mjs`, `unity-srd-viewer/Assets/Scripts/OrbitDeck/OrbitDeckState.cs`, `src/web/src/sim/physicsEngine.ts`, `src/web/src/types/satellite.ts`.

### tools/srd-mock-host/mock-host.mjs (828 lines) [tracked]
- Purpose: headless scripted host — mints an instructor token, joins/creates a room, claims the host seat, streams `host_state` at 10 Hz with a four-fault rotation mirroring the TS twin's authored values.
- Key exports/symbols: `loadSocketIoClient()`, `parseDotEnv()`, `requireRegistrationSecret()`, `parseArgs()`, `mulberry32()`, `approach()`, `nominalState()`, `mkAlarm`, `FAULT_DEFS` (4 faults with activate/tickActive/tickRecovery/finalize), `FAULT_ROTATION`, `MockTwin` (tick loop: orbital fallback formulas, eclipse, panel tracking, RF jitter, fault schedule, health penalty), `ensureRoom()`, `main()`.
- Contracts/invariants:
  - Emits EXACTLY the field names `OrbitDeckState.cs` reads (server does no field-name validation — HostStateSchema is structural only).
  - Reads `TOKEN_REGISTRATION_SECRET` from `src/server/.env` itself; never prints it; exits 2 if absent.
  - `--operator` must match `^[A-Z0-9-_]+$` (the server's AuthBodySchema); `--script` in {demo, nominal, selftest}; `--fault-interval` floored at 0.5 s.
  - Fault ramps are time-compressed: engine authored values, compressed windows (`RAMP_SECONDS` per fault); alarms cleared by flipping `cleared: true`; `globalHealth = max(5, 100 - penalty)`.
  - `recovering` is a mock-only status during recovery tails (engine snaps to nominal).
  - 20 s fail-fast if the join never completes; SIGINT/SIGTERM clean exit 0; `--duration` also exits 0.
- Cross-refs: `self-test.mjs` spawns it; `srd-protocol.yml` runs `self-test.mjs`; web twin `physicsEngine.ts` values are the source of truth it mirrors.
- Observations:
  - Solar panel power is zeroed in eclipse but `battery.netPowerWatts` is computed as `solar - 130` with no clamp — in eclipse net power is ~-130 W yet `stateOfChargePct` never changes; a display reading SoC sees a static value through a whole eclipse (mock-host.mjs:608-621).
  - `activeFaults` filtering drops a fault of the same type before the new one is pushed (`filter((f) => f.inst.type !== type && !f.inst.done)`) — with a 45 s interval and 18 s lifecycle this never overlaps, but overlap semantics would silently drop the older instance (mock-host.mjs:636-638).

### tools/srd-mock-host/self-test.mjs (353 lines) [tracked]
- Purpose: deterministic end-to-end check — throwaway server on PORT 4012, mock host with `--script selftest --fault-interval 3 --duration 12`, raw trainee client; asserts rate >=90 events @ 8.5–11.5 Hz, an alarm active→cleared, exact field-name checklist vs `OrbitDeckState.cs`, and monotonic `missionTimeSeconds`.
- Key exports/symbols: `CHECKLIST` (top-level RdwState 19 keys + nested component keys + mirror envelope + alarm), `spawnAndLog`, `waitExit`, `waitForServerHealth`, `mintToken`, `pickLatestChecklistStates`, `finish()`.
- Contracts/invariants:
  - PORT 4012 (4011 belongs to the protocol harness); scratch `D:/OrbitDeck/.tmp-srdmock` (gitignored via `.tmp-*/`); server child killed on every exit path; scratch kept only on failure.
  - Trainee join retries capped at 5 (server join rate limit 10/60 s per socket) on `NO_INSTRUCTOR`/`ROOM_NOT_FOUND`.
- Cross-refs: `srd-protocol.yml` step "SRD mock-host self-test"; `mock-host.mjs`.
- Observations:
  - `SCRATCH = 'D:/OrbitDeck/.tmp-srdmock'` is a hard-coded absolute Windows path — the CI job runs on `ubuntu-latest`; `fs.mkdirSync('D:/OrbitDeck/.tmp-srdmock')` on Linux creates a literal `D:/OrbitDeck`-style RELATIVE directory (colon is legal in POSIX filenames), so the test "works" by accident and drops an odd tree in the runner's cwd (self-test.mjs:39).
  - Check d: `lastMt` is updated from the envelope `mt`, then compared against `m.state?.missionTimeSeconds`; on a violation it sets `monotonic=false`, but it never updates `lastMt` from `smt` — the cross-check is one-directional and loose (self-test.mjs:322-331).

### tools/srd-protocol-check/README.md (100 lines) [tracked]
- Purpose: explains the protocol harness — the two fatal shipped-C# bugs it isolates (B1 client-initiated `40` heartbeat; B2 `Substring(2)` off-by-one event parse), wire frames, run modes, pass criteria.
- Key exports/symbols: bug table B1/B2; wire-frame transcript; run instructions (`node harness.mjs`, `--legacy`).
- Contracts/invariants: EVENT payload starts at offset 1 of `rest` (`rest.Substring(1)` in C#); the server closes a socket on a second CONNECT (`40`) in an open namespace.
- Cross-refs: `harness.mjs`, `SrdConnection.cs`, `srd-protocol.yml`.

### tools/srd-protocol-check/harness.mjs (623 lines) [tracked]
- Purpose: red→green harness — boots the real server on PORT 4011, mints instructor+trainee tokens, creates `harness-room`, runs a real socket.io host at 10 Hz plus LEGACY and FIXED raw-ws clients modelled frame-for-frame on the C#; asserts GREEN fixed client survives to T while LEGACY is closed (B1) and parsed zero of its raw frames (B2).
- Key exports/symbols: `parseDotEnv()`, `RawClient` (open/send/onFrame/onEvent, `_startHb` legacy `40` heartbeat), `startHost()`, `waitServerReady()`, `main()`; `--legacy`, `--timeout=<s>` (watchdog exit 124), `--mock-host`, `--help`.
- Contracts/invariants:
  - PORT 4011 (never 4000); `--mock-host` runs an in-process fake Engine.IO server and exits 0 iff the fixed client parses >=5 `mirror_state` frames — no real server, no secrets (CI's chosen mode).
  - Trainees join only after the host is seated (`session_state_update` shows `instructorSocketId`/`hostSocketId`), eliminating the `NO_INSTRUCTOR` race.
  - `--timeout` default 120 s; 0 disables. Full run holds to `T = firstMirror + pingInterval + pingTimeout + 15 s`.
  - The legacy model counts `rawMirrorFrames` before parsing so B2 is provable independently of B1.
- Cross-refs: `srd-protocol.yml` (runs `--mock-host --timeout=60` and `--help`); loads `ws` from src/server and `socket.io-client` from src/web node_modules.
- Observations:
  - `--mock-host` fake server replies `40` to ANY frame starting with `40`, including the legacy heartbeat — harmless because only the fixed client is exercised in that mode (harness.mjs:452-462).
  - In full mode the host's `host_state` payload is a tiny 5-field stub (`attitude.roll`, `missionClock`, …), not the real twin shape — this harness validates transport semantics; the field-name contract is covered by `self-test.mjs` (harness.mjs:387-397).

### tools/blender/build_satellite.py (709 lines) [tracked]
- Purpose: Blender 4.x headless authoring of the satellite digital twin in deployed configuration → glTF 2.0 `.glb` for the web pipeline; LOD1 variant via `ORBITDECK_LOD_SCALE`.
- Key exports/symbols: materials (MLI_GOLD/SILVER, SOLAR_CELL, DARK_CARBON, LENS_GLASS, DISH_MESH, THRUSTER_NOZZLE, BOOM_ROD, LED_BEACON_MAT, BOOM_ROD_COPPER, GOLD_PLATING, THERMAL_BLACK_ANODIZE, MLI_TAPE, SILICONE_ELASTOMER); helpers `_seg()`, `add_box`, `add_cyl`, `add_cone`, `add_sphere`, `add_torus`, `build_solar_wing`; `NODE_NAMING_CONTRACT` (33 labels); `assert_node_naming_contract()`; exports to `ORBITDECK_GLTF_OUT` (default `src/web/public/models/satellite/satellite.glb`).
- Contracts/invariants:
  - Node naming contract: names are load-bearing — `SatelliteModelGLTF.tsx` resolves parts/kinematic pivots/fault shaders by exact object name; the build FAILS before export if any contract entry has no object (build_satellite.py:607-683).
  - Coordinate system: ±X solar wings, +Y radiator, −Y avionics, +Z S-band dish, −Z nadir payload.
  - `ORBITDECK_LOD_SCALE` (default 0 = full LOD0) scales primitive segment counts; min 4 segments; scaling lives inside primitive helpers so object names are untouched. LOD1 is built by lower subdivision, NOT post-hoc decimation — `export-satellite-lod1-glb.mjs` provably cannot collapse the flat-shaded seam-split mesh (build_satellite.py:73-97).
  - RW_2 is the fault wheel, RW_4 the active spare; `ST_1`/`ST_2` are config keys (objects are `ST_1_LENS` etc.).
- Cross-refs: CI web asset budget (GLB ≤ 300 KiB) on the exported artifact; `src/web/scripts/export-satellite-lod1-glb.mjs`; `SatelliteModelGLTF.tsx`; `Assets/Import/w104-manifest.json`.
- Observations:
  - Contract label `PANEL_*_HINGE_*` accepts only HINGE_1/HINGE_2 — there are two inter-segment hinges for three panels, which is correct but reads like a gap next to `PANEL_PORT_1..3` (build_satellite.py:635-636).
  - `add_sphere` passes `ring_count` through `_seg()` too — at a very low LOD ring counts floor at 4, a potentially degenerate sphere; the GLB still builds (build_satellite.py:138-146).---

## unity-srd-viewer — runtime scripts (Assets/Scripts/OrbitDeck/)

### unity-srd-viewer/Assets/Scripts/OrbitDeck/OrbitDeck.SrdViewer.asmdef (14 lines) [tracked]
- Purpose: defines the runtime assembly `OrbitDeck.SrdViewer`.
- Key exports/symbols: rootNamespace `OrbitDeck.SrdViewer`; `references: []` (zero package dependencies — the Sony plugin is not needed to compile); autoReferenced true.
- Contracts/invariants: no reference to gltfast/Sony/URP assemblies — the runtime scripts import only UnityEngine + BCL (REVIEW.md "Verified correct" section).
- Cross-refs: Tests.asmdef and all editor asmdefs reference this assembly by name.

### unity-srd-viewer/Assets/Scripts/OrbitDeck/MiniJson.cs (246 lines) [tracked]
- Purpose: minimal recursive-descent JSON parser/serializer used to parse the socket.io event envelope (JsonUtility cannot parse arrays or read the event name).
- Key exports/symbols: `MiniJson.Parse(string)`, `MiniJson.Serialize(object)`; parsed model = Dictionary<string,object> / List<object> / boxed primitives.
- Contracts/invariants:
  - Objects→Dictionary, arrays→List, numbers→double (invariant culture).
  - Malformed input NEVER throws — it silently under-parses (pinned by MiniJsonTests).
  - `Parse("40")` returns the NUMBER 40: the caller must strip Engine.IO/socket.io type digits before calling (SrdConnection does).
  - Whitespace before a value after ':' or after ',' is skipped (fixed 2026-11-04; earlier builds degraded pretty-printed JSON to 0.0).
- Cross-refs: SrdConnection (envelope parse + auth/join serialization), MiniJsonTests.
- Observations:
  - `Parse` uses static `_pos`/`_src` fields — not reentrant/thread-safe. It is only called on the main thread (HandleFrame runs via EnqueueMain), so this holds today, but a future direct call from ReadLoop would corrupt state (MiniJson.cs:30-32).
  - Named "JSON5-ish" in the header but implements plain JSON with tolerant malformed handling; unicode escapes decode to a single char (no surrogate-pair joining) (MiniJson.cs:120-128).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/OrbitDeckState.cs (217 lines) [tracked]
- Purpose: partial C# mirror of the streamed `SatelliteState` + `mirror_state` envelope; field names chosen so Unity's JsonUtility matches by name.
- Key exports/symbols: `RdwWheel`, `RdwStarTracker`, `RdwThermalNode`, `RdwPropulsion`, `RdwSolarArray`, `RdwBattery`, `RdwRf`, `RdwAttitude`, `RdwMagnetorquer`, `RdwSpaceWeather`, `RdwAlarm`, `RdwState` (+ `Wheel(int)`, `Tracker(int)`), `RdwMirrorState`.
- Contracts/invariants:
  - Field names MUST equal the wire keys exactly (src/web/src/types/satellite.ts) — JsonUtility silently leaves a typo'd field at default; pinned by OrbitDeckStateDataModelTests (independent JSON literal, 40+ field asserts).
  - Undeclared wire fields (spacecraftModel, battery.cells, rf extras, apogee/perigee, groundStations) are ignored by design — the lean model stays future-proof.
  - `status` strings: nominal | warning | critical | emergency | offline | recovering.
  - By-id helpers return null for a missing id / null array (renderer depends on the no-op contract).
- Cross-refs: SrdConnection.HandleSocketEvent (JsonUtility.FromJson<RdwMirrorState>), SrdSatelliteRenderer, mock-host.mjs (`nominalState()` mirrors this shape), tools/srd-mock-host/self-test.mjs CHECKLIST.
- Observations:
  - `RdwState.timestamp` is `long` while `missionTimeSeconds` is `float` — a long-running mission above ~4.6 h (16,777 s) loses sub-second precision in float32; the HUD floor-truncates to whole seconds so display is unaffected (OrbitDeckState.cs:162-163).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdConnection.cs (612 lines) [tracked]
- Purpose: hand-rolled socket.io v4 / Engine.IO v4 client over Unity's ClientWebSocket — the viewer's whole network layer.
- Key exports/symbols: `SrdConnState` enum, `SrdConnectionConfig` (serverBaseUrl, roomId, spacecraftId, scenarioId), `SrdConnection` (`Configure`, `StartConnection`, `StopConnection`, `LastState`, `LastStateArrivedAtUtc`, `State`, events `OnMirrorState`/`OnStatus`/`OnServerError`/`OnState`, static `FormatServerErr`).
- Contracts/invariants:
  - Wire protocol: client `"0"` → server `0{json}` → client `40{"token":…}` → server `40` ack → client `42["join_room",{…}]`; heartbeat is SERVER-owned (`2`→`3`); a client-initiated `40` is a CONNECT and gets the socket closed (the B1 bug; tools/srd-protocol-check proves both this and B2 the `rest.Substring(2)` off-by-one).
  - Trainee seat only: mints `POST /api/auth/token {"role":"trainee"}` with 10 s timeout (MINT_TIMEOUT_MS); never sends host_state.
  - Frame reassembly: accumulates until `WebSocketReceiveResult.EndOfMessage` before dispatch (the 2026-10-14 review finding #4 fix).
  - Reconnect: 1000 ms doubling to 5000 ms cap, reset on clean connect; handshake watchdog 20 s (both in-handler and Update); F5 generation counter abandons stale DoConnect coroutines; F6 serializes SendAsync (one in-flight max, 2 s bounded wait).
  - `LastStateArrivedAtUtc` is UTC epoch ms as double (not float; not Time.time) — SrdTelemetrySimulator's freshness arbitration depends on this clock domain.
  - Frames are dispatched to the main thread via a queue drained in LateUpdate.
- Cross-refs: SrdViewerBootstrap (creates + configures), SrdTelemetrySimulator (freshness), SrdTelemetryReplayRecorder/StreamHealthMonitor/AudioManager (OnMirrorState), tools/srd-protocol-check/harness.mjs (models this file frame-for-frame), SrdConnectionErrorFormatTests.
- Observations:
  - `FormatServerErr` handles code/message/reason but NOT `details` — a payload with only `details` (the host_state validation path per the test's own comment) surfaces as the generic "server error" (SrdConnection.cs:466-483 vs SrdConnectionErrorFormatTests.cs:64-69).
  - `SendText` blocks the CALLING thread up to 2 s waiting for the previous send (main-thread callers include HandleFrame's pong reply). Bounded, but a wedged send stalls one frame (SrdConnection.cs:535-543).
  - OnDestroy/StopConnection bump `_connectGeneration` and abort; the read thread is a background thread never joined (documented non-issue in REVIEW.md finding #5).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdSatelliteRenderer.cs (634 lines) [tracked]
- Purpose: binds the imported W104 satellite GLB by node name and drives attitude, wheel spin, fault/lock tints, FLIR thermal paint, and solar-wing yaw from the current state.
- Key exports/symbols: `connection`, `satelliteRoot`, `worldUnitsPerMeter` (default 0.5), `faultIndicators`, `thermalMode`, `CurrentDisplayedState`, `IsExternalStateOverrideActive`, `IsReplayHoldingState`, static `SelectRenderState(bool, RdwState, RdwState)`, `SetExternalStateOverride`, `ClearExternalStateOverride`, `SetSimulatedState`, `RebindNodes`, `ApplyState`, node accessors (`BusTransform`, `RadiatorTransform`, `DishTransform`, `SolarPortTransform`, `GetWheelTransform`, `GetTrackerTransform`).
- Contracts/invariants:
  - W104 names bound exactly: BUS, RADIATOR, RW_1..4 (rotors), ST_1_LENS/ST_2_LENS, DISH, LED_BEACON, SOLAR_ARRAY_PORT/STARBOARD (prefix); missing node = no-op, never crash.
  - Display precedence: external (replay/scrub) override > simulated (offline demo) > live connection (CurrentDisplayedState; pinned by SelectRenderState tests).
  - Web-parity tunables from tuning.ts: RW_ROTATION_FACTOR 0.1, EMISSIVE_HALF 0.5, LED_BLINK_FREQ 1 Hz, RW2_PULSE 3.2 Hz, ST_PULSE 4.0 Hz, DISH sway 0.14 Hz / 3° / ratio 1.618; per-node hexes 0xef4444/0xf59e0b/0x94a3b8/0x10b981.
  - Writes BOTH URP (`_BaseColor`/`_EmissionColor`) and glTFast (`baseColorFactor`/`emissiveFactor`) property names via MaterialPropertyBlock; emission intensity premultiplied into RGB (alpha 1) — pinned by SrdSatelliteRendererWriteColorTests.
  - Non-finite guards: NaN/±Inf rpm → wheel does not turn (wrap loop cannot run away); non-finite attitude → level bus; NaN thermal → skipped/fallback, never painted white-hot except through the FLIR palette's documented NaN rule.
  - Solar wings: both wings yaw from solarArrays[0] with the identical angle (π − θ), web parity.
- Cross-refs: OrbitDeckState.cs, SrdFlirPalette, SrdTelemetrySimulator/ReplayRecorder (Set*), SrdSubsystemCallouts/GroundTrackCones/GuidanceVectors (transform accessors), W104 contract copies (web gltfPipeline.test.ts, SatelliteGlbImporter, SatelliteRigAdder, SrdSceneBuilder, w104-manifest.json) enforced cross-language by src/web/tests/unit/w104ContractParity.test.ts.
- Observations:
  - `PulsePhase` deliberately does NOT wrap phase (irrational Lissajous ratio); phase grows unbounded with wall clock — fine at 0.14 Hz but a long-running session accumulates ~31k rad/day; documented benign (SrdSatelliteRenderer.cs:548-557).
  - `WriteColor(Transform...)` allocates a Renderer[] via GetComponentsInChildren on every tinted write (comment says a cache exists, but the code re-fetches each call); the test name "ReusesStableRendererSet" pins behavior, not allocation. A per-node cache was claimed in the test comments ("per-node renderer-array cache, 2026-10-18") yet the shipped class holds no renderer cache field — the tests would not catch the allocation regression (SrdSatelliteRenderer.cs:490-499 vs SrdSatelliteRendererWriteColorTests.cs:1-9).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdViewerBootstrap.cs (340 lines) [tracked]
- Purpose: one component that builds the whole runtime rig — SrdConnection, placeholder satellite rig, orbit ring, 3-D HUD — and streams status into TextMesh labels.
- Key exports/symbols: serialized `serverBaseUrl`/`roomId`/`spacecraftId`/`scenarioId`, `autoBuildRig`, `showHud`, `hudWorldHeight`; private `BuildOrbitRing`, `BuildHud`, `MakeText`, `Update`.
- Contracts/invariants:
  - Orbit-ring math: radius = ORBIT_RING_SEED (3.0) + altitudeKm / ORBIT_KM_PER_UNIT (176.97 = 6371/36), rotation Euler(inclinationDeg, 0, 0) — SRD-14 parity with web tuning.ts / earthFrameMath.ts.
  - URP shader discipline: URP/Unlit for HUD + ring, URP/Lit for placeholder cubes — built-in shaders render magenta.
  - Transparent ring: `_Surface=1`, blend keywords, `_Cull=Off` (the flat quad strip is single-sided), renderQueue Transparent.
- Cross-refs: SrdConnection, SrdSatelliteRenderer, SrdDisplayFallbackController (does not touch bootstrap), SrdSceneBuilder.CreateBootstrapRoot (sets server/room), SrdInspectionController (toggles `showHud`).
- Observations:
  - `MakeTransparentUnlit` sets the pre-URP17 keyword recipe (`_ALPHABLEND_ON`) that `SrdUrpMaterialUtility.MakeTransparent` documents as a NO-OP under URP 17 — the bootstrap's ring may render opaque under the installed URP 17.6 while the utility (used elsewhere?) holds the correct recipe. The ring's alpha 0.35 material would appear solid; no test covers material surface type (SrdViewerBootstrap.cs:200-227 vs SrdUrpMaterialUtility.cs:1-22).
  - HUD alarm line shows `_lastStatus` (connection status), not the alarm count/text; the `alarmText` name over-promises (SrdViewerBootstrap.cs:304-308).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdFlirPalette.cs (65 lines) [tracked]
- Purpose: 6-stop FLIR false-colour ramp, a 1:1 port of src/web/src/components/3d/thermalPalette.ts over [-20 °C, 100 °C].
- Key exports/symbols: `SrdFlirPalette.ForTemperature(float)`.
- Contracts/invariants: exact stop table (black 0.00, deep purple 0.25, red 0.45, orange 0.60, yellow 0.80, white-hot 1.00); NaN → white-hot; −Inf → black; +Inf → white-hot; linear lerp between stops. Pinned by SrdFlirPaletteTests (stop table, midpoints, luma monotonicity, blue-dip web parity, non-finite, clamping).
- Cross-refs: SrdSatelliteRenderer.ApplyThermal, SrdThermalLegend (ramp texture), SrdSatelliteRendererWriteColorTests (expected colour source).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdKeyOwnership.cs (78 lines) [tracked]
- Purpose: process-wide registry of the keys the central input router (`SrdInspectionController`) owns, so secondary components don't double-handle a toggle.
- Key exports/symbols: static `SrdKeyOwnership.IsOwnedByRouter(KeyCode)`, `IsFreeForSecondary(KeyCode)`; RouterOwned set = V,Tab,T,F,H,C,M,E,L,G,W,B,P,K,X,O,Y,U,I.
- Contracts/invariants: secondary readers (AudioManager M, CinematicDirector P, StreamHealthMonitor Y, ReplayRecorder K/Space) must check here first or the toggle fires twice and nets to no change. Space is checked via IsOwnedByRouter but is deliberately NOT in the RouterOwned set — the router's own `replayOwnsTimelineKeys` guard decides who handles it (SrdKeyOwnership.cs:44-64, SrdTelemetryReplayRecorder.cs:263-269).
- Cross-refs: SrdInspectionController (the router), five secondary components, SrdDesktopOverlay (IMGUI buttons are not key-gated — clicking a button and having a key fire both would be user-driven, not double-fire).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdObjectUtility.cs (37 lines) [tracked]
- Purpose: runtime-safe destruction helper — `Destroy` in play mode, `DestroyImmediate` in edit mode.
- Key exports/symbols: `SrdObjectUtility.DestroyRuntimeObject(Object)`.
- Contracts/invariants: DestroyImmediate is edit-mode-only; EditMode tests observe destruction immediately, players must defer.
- Cross-refs: SrdStreamHealthMonitor, SrdEarthAtmosphere, SrdSpaceWeatherEnvironment, SrdFlightGauges, SrdThermalLegend, SrdConstellationFleetVisualizer (collider stripping).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdUrpMaterialUtility.cs (78 lines) [tracked]
- Purpose: correct URP-17 alpha-blend material setup (the `_SURFACE_TYPE_TRANSPARENT` shader_feature keyword, blend state, depth pass off).
- Key exports/symbols: `SrdUrpMaterialUtility.MakeTransparent(Material, Color, bool cullOff)`.
- Contracts/invariants: `_Surface=1` alone is a NO-OP under URP 17; `_ALPHABLEND_ON` doesn't exist in URP 17. Must enable `_SURFACE_TYPE_TRANSPARENT`, set Src/Dst blends, disable DepthOnly/ShadowCaster passes, RenderType=Transparent, Transparent queue.
- Cross-refs: none yet — no runtime script calls it (the other components hand-roll the old recipe, see SrdViewerBootstrap observation). It is dead code unless wired.

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdInspectionController.cs (363 lines) [tracked]
- Purpose: the central keyboard router + view-preset/scale controller for the SRD rig (WholeSatellite ↔ BusDetail; manual orbit; subsystem focus keys).
- Key exports/symbols: `SrdViewPreset` enum; `currentPreset`, `wholeSatelliteScale` (0.055), `busDetailScale` (0.16), `displayVolumeCenter` (0, 0.08, 0.065); `ToggleViewPreset`, `SetPreset`, `SetManualOrientation(Vector3 eulerDegrees)`, `AddYawOffset(float)`, `Toggle*` handlers for every subsystem key.
- Contracts/invariants:
  - SINGLE writer of `transform.localRotation` on the rig — mouse drag, arrows, [Space] reset and the cinematic pan all route through it; SrdCinematicDirector calls SetManualOrientation/AddYawOffset instead of touching the transform (fixes the two-writer fight, 2026-10-20).
  - All hotkeys listed in its header are handled here; secondaries check SrdKeyOwnership.
  - Scale transitions SmoothDamp to `worldUnitsPerMeter` and (when satelliteRoot != self) localScale.
  - Replay owns Space/arrows while `IsReplayActive` — inspection controls defer (`replayOwnsTimelineKeys`).
- Cross-refs: SrdKeyOwnership (the set mirrors this file's handler list), SrdCinematicDirector, SrdTelemetryReplayRecorder, SrdSatelliteRenderer, SrdSceneBuilder/SatelliteRigAdder (attach it).
- Observations:
  - `SetPreset` changes `currentPreset`/`_targetScale` but the initial `_targetScale` is read in Awake; EditMode adds components without Awake, so tests only see field defaults (SrdInspectionControllerTests) — the transition math is untested.
  - Key `W` toggles space weather here while `SrdInspectionController` also consumes WASD for orbit; `W` is both "space weather" and "orbit up" — ArrowUp/A/D/S/W all rotate, so pressing W both orbits and toggles (SrdInspectionController.cs:148-151 vs 252-255).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdDesktopCameraController.cs (243 lines) [tracked]
- Purpose: desktop (non-SRD) orbit/pan/zoom camera with inertial smoothing and hero-pose reset.
- Key exports/symbols: `target` (0,0.08,0.065), `defaultHeroPosition` (0.12,0.16,-0.28), distance limits 0.08–2.0, sensitivities, `ResetToHeroView()`, `ToggleFramingPreset()`.
- Contracts/invariants:
  - Hero pose is DERIVED via `Quaternion.LookRotation(target - heroPos)` and Unity's own euler decomposition — never hard-coded (the 2026-10-20 fix for the 180°-off yaw).
  - Camera backs off along its own `-Z` (`rot * Vector3.back * distance`) so it looks AT the focus; pinned by SrdDesktopAndSceneTests (position < 2 cm error, dot(forward,toTarget) > 0.99) and the play gate.
  - Input: LMB orbit, RMB/MMB pan, scroll zoom clamped, arrows orbit, Space reset, V/Tab toggle framing.
- Cross-refs: SrdDisplayFallbackController (enables/disables), SrdSceneSmokeGate/SrdDesktopPlayGate (assert hero pose/aim), Main.unity (Main Camera).
- Observations: `_targetRoll` is captured from `look.eulerAngles.z` and applied, so the authored pose is reproduced including any roll; only `_pitch`/`_yaw` are damped, `_roll` is applied instantly (fine for a fixed 0/z pair, but an authored roll would pop) (SrdDesktopCameraController.cs:104-116, 222-241).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdDisplayFallbackController.cs (140 lines) [tracked]
- Purpose: detects whether the Sony SRD is connected (via reflection on `SRD.Utils.SRDProjectSettings.IsRunWithoutSRDisplayMode`) and enables desktop camera/overlay or stands them down.
- Key exports/symbols: `desktopCamera`, `orbitController`, `desktopOverlay`, `ResolveReferences()`, `EnforceDisplayMode()`.
- Contracts/invariants: reflection tries three assembly-qualified type names; any exception → desktop mode (fail-safe); in desktop mode it deactivates `SRD.Core.SRDManager`/`SRDCameras` and any Eye/Watcher/SRDisplay cameras to prevent double rendering. In SRD mode disables the desktop trio.
- Cross-refs: SrdProjectSettingsTests (SRDProjectSettings.asset must say RunWithDisabled), SrdDesktopPlayGate (camera must stay enabled in play).
- Observations: `Update` re-runs `EnforceDisplayMode` until `_checkedHardware` flips (it flips on first call), so the scan of ALL MonoBehaviours/Cameras runs at most twice; cheap but the `FindObjectsByType<MonoBehaviour>` scan on every scene with many components is heavy if it ever re-armed (SrdDisplayFallbackController.cs:65-71, 109-129).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdTelemetrySimulator.cs (325 lines) [tracked]
- Purpose: offline 10 Hz demo telemetry generator with fault-injection hotkeys [1]/[2]/[3]/[4]/[0] and [D] force-demo override; yields to a fresh live stream.
- Key exports/symbols: `isSimulationActive`, `autoActivateWhenOffline`, `forceDemoMode`, fault flags (`faultRw2Bearing`, `faultStarTracker`, `faultEclipse`, `activeRw4Spare`), read-only `Rw2Friction`/`Rw2TemperatureC`/`RadiatorTemperatureC`, static `IsLiveStateFresh(RdwState,double,double,double)`, static `ShouldYieldToLive(bool,bool,bool)`, `ClearAllFaults()`, `RecordAndDisplaySyntheticState(RdwState)`.
- Contracts/invariants:
  - Live-vs-demo arbitration is a pure pair of statics: LIVE iff a snapshot exists AND arrival timestamp is finite, non-future, <= 2 s old (UTC epoch ms — the clock-domain bug fix); demo runs when stale/unfresh unless `autoActivateWhenOffline` is false; `forceDemoMode` overrides.
  - 10 Hz tick uses a while-loop with MAX_CATCHUP_TICKS=5 and drops backlog (no burst replay after a hitch).
  - Thermal node ids MUST be the engine roster 'OBC'|'BAT'|'PAYLOAD'|'RW_BOX'|'PROPULSION' (lowercase ids made FLIR lookups miss; fixed 2026-10-20).
  - Every `isActive` set on wheels so RW-4 spare indicator lights (fixed 2026-10-20).
  - Synthetic frames go through `RecordAndDisplaySyntheticState` (same seam tests use) → replay history + `SetSimulatedState`.
- Cross-refs: SrdSatelliteRenderer (SetSimulatedState, IsReplayHoldingState), SrdTelemetryReplayRecorder.RecordFrame, SrdDesktopOverlay/Dock buttons, SrdDesktopPlayGate (CurrentDisplayedState non-null after 180 frames), SrdTelemetrySimulatorTests.
- Observations:
  - `IsLiveStateFresh` rejects a future timestamp (clock skew) — a host whose clock is AHEAD would be treated as stale and demo frames would override live mirrors until 2 s after its timestamps catch up (SrdTelemetrySimulator.cs:60-68).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdTelemetryReplayRecorder.cs (323 lines) [tracked]
- Purpose: rolling 10-minute O(1) ring buffer of telemetry frames + scrubbing/playback, with explicit renderer-ownership (external state override) while replay is active.
- Key exports/symbols: `SrdReplayRingBuffer<T>` (`Add` returns evicted, `Get(chronological)`, `RemoveOldest(out T)`, `Clear`), `maxBufferFrames` (6000), `isReplayMode`, `IsPlaying`, `RecordedFramesCount`, `CurrentCursorIndex`, `CurrentReplayFrame`, `RecordFrame`, `ToggleReplayMode`, `ScrubBy(int)`, `TogglePlayback`, `StopReplayAndReleaseRenderer`.
- Contracts/invariants:
  - Ring is chronological (0=oldest); Add overwrites oldest and reports eviction; Get throws out of range (pinned).
  - While replay is active, live frames keep recording and the cursor stays pinned to the same historical frame (clamped to new oldest when evicted; resize keeps cursor valid) — pinned by SrdTelemetryReplayRecorderTests.
  - Replay owns the renderer via SetExternalStateOverride; leaving replay/replay-disable/destroy releases it idempotently.
  - [K]/[Space] checks SrdKeyOwnership so the router and recorder never double-fire.
- Cross-refs: SrdSatelliteRenderer (ExternalStateOverride), SrdTelemetrySimulator (RecordFrame), SrdDesktopOverlay dock, SrdInspectionController's replayOwnsTimelineKeys, SrdReplayDemoLauncher, SrdDesktopPlayGate (>= 10 frames).
- Observations: `Update` reads Comma/Period/LeftArrow/RightArrow even when the central router owns Left/Right for inspection orbit — the router suppresses arrows during replay (`replayOwnsTimelineKeys`), so scrubbing wins only while replay is active; when replay is OFF, Left/Right scrub is skipped by the early return (SrdTelemetryReplayRecorder.cs:255-261).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdAudioManager.cs (165 lines) [tracked]
- Purpose: procedural audio — reaction-wheel gyro whine (pitch tracks RW-2 rpm), alarm warble while a wheel/tracker is faulted, 25 ms telemetry chirp per mirror frame.
- Key exports/symbols: `isMuted`, `masterVolume`, `wheelGyroVolume`, `telemetryPingVolume`, `alarmVolume`.
- Contracts/invariants: OnAudioFilterRead synthesizes in-place with zero external clips; non-finite rpm falls back to 2400; [M] only fires if not router-owned.
- Cross-refs: SrdConnection.OnMirrorState (ping trigger), SrdSatelliteRenderer.CurrentDisplayedState (rpm/alarm), SrdAudioManagerTests (defaults/mute).
- Observations: OnAudioFilterRead runs on the AUDIO thread and reads `_currentGyroFreq`/`_isAlarmActive`/`_pingTimeRemaining` written by the main thread — plain floats/bools, so torn reads are technically possible but benign (worst case a one-buffer frequency glitch); no `volatile`/interlock (SrdAudioManager.cs:109-155).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdDesktopOverlay.cs (336 lines) [tracked]
- Purpose: IMGUI mission-control HUD + interactive dock for desktop mode (telemetry banner, hardware badge, buttons for every toggle, F1 cheat sheet).
- Key exports/symbols: `showOverlay`, `showHelpCard`; `FindControllers()` resolves ten sibling components; `DrawTopTelemetryBar`, `DrawHelpAndControlDock`, `DrawActionRow`.
- Contracts/invariants: null-safe attitude row (missing `attitude` object no longer NREs per frame — fixed 2026-10-20); buttons call the same public toggles the hotkeys use.
- Cross-refs: every subsystem component (via serialized refs + FindAnyObjectByType), SrdDesktopPlayGate (component attached), Main.unity.
- Observations:
  - The banner hard-codes "550 km SSO" instead of reading `state.altitudeKm` — a display showing a 520 km mock still claims 550 km (SrdDesktopOverlay.cs:192).
  - `FindControllers` runs in Awake only; components created later (e.g. by a delayed bootstrap) are missed until a manual rewire (SrdDesktopOverlay.cs:45-62).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdSubsystemCallouts.cs (234 lines) [tracked]
- Purpose: 3-D floating TextMesh annotations anchored to RW-2, ST-1, solar port, dish, radiator, with leader lines and nominal/warning/critical colours.
- Key exports/symbols: `showCallouts`, colour/line settings, `ToggleCallouts()`.
- Contracts/invariants: callouts are built in Start from renderer accessors (null anchors skipped); [C] toggles; content reads `CurrentDisplayedState` (replay-aware).
- Cross-refs: SrdSatelliteRenderer accessors, SrdInspectionController ([C]), SatelliteRigAdder/Main.unity, SrdSubsystemCalloutsTests (defaults/toggle).
- Observations:
  - ST-1 text is hard-coded `"LOCKED (54 stars)"` regardless of `trackedStars` — a lock with 3 stars still says 54 (SrdSubsystemCallouts.cs:196-198).
  - Radiator temp reads `thermalNodes[1]` by INDEX, not by id 'PAYLOAD' — if the roster order changes, the legend labels the wrong node's temperature (SrdSubsystemCallouts.cs:221-230). Same index assumption exists nowhere else (other code uses ids).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdFlightGauges.cs (253 lines) [tracked]
- Purpose: 3-D left-perimeter flight gauges — battery SoC fill bar + colour, EPS net power, propellant mass/pressure, RF SNR/carrier.
- Key exports/symbols: `showGauges`, `gaugePosition` (-0.13, 0.08, 0.065), `IsShowingGauges`, `ToggleFlightGauges()`.
- Contracts/invariants: NaN readings fall back to nominal defaults; SoC bar scales/colours at 70/40 % thresholds; colliders stripped via SrdObjectUtility.
- Cross-refs: SrdSatelliteRenderer.CurrentDisplayedState, SrdInspectionController ([I]), SrdFlightGaugesTests.
- Observations: the `_gaugeBgMaterial` is given `_Surface=1` + renderQueue 3020 but none of the URP-17 transparency recipe (keyword/blend/ZWrite) — under URP 17 it renders opaque, the same class of bug SrdUrpMaterialUtility exists to fix (SrdFlightGauges.cs:80-83).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdThermalLegend.cs (189 lines) [tracked]
- Purpose: 3-D FLIR colour legend + peak-temperature marker on the right perimeter; visible only while `SrdSatelliteRenderer.thermalMode` is on.
- Key exports/symbols: `showLegend`, `legendPosition` (0.13, 0.08, 0.065), `legendHeight`/`legendWidth`.
- Contracts/invariants: ramp texture sampled from SrdFlirPalette over [-20, 90] °C (note: legend spans 90 while the palette spans 100); peak marker normalised over [-20, 90].
- Cross-refs: SrdSatelliteRenderer.thermalMode, SrdFlirPalette, SrdThermalLegendTests.
- Observations:
  - The legend maps the peak pointer with `InverseLerp(-20, 90, maxTemp)` but the ramp stops are defined over [-20, 100] — a 95 °C peak would sit at the top of the bar while the palette colour at 95 °C is not yet white-hot; a minor visual mismatch (SrdThermalLegend.cs:56-66 vs 166-168).
  - Header claims stops "-20 Indigo → 0 Cyan → 25 Green → 45 Amber → 70 Red → 85+ White-Hot" — that is NOT the actual ramp (black/purple/red/orange/yellow/white). Stale comment (SrdThermalLegend.cs:5-8).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdExplodedViewController.cs (144 lines) [tracked]
- Purpose: [E] exploded view — SmoothDamp displacement of structural panels/avionics along per-part direction vectors.
- Key exports/symbols: `isExploded`, `explodedOffsetMeters` (0.045), `transitionDuration` (0.6), `ToggleExplodedView()`.
- Contracts/invariants: parts registered by exact node name (SOLAR_ARRAY_PORT/STARBOARD, RADIATOR, RADIATOR_TRIM, HATCH_AVIONICS, BUS_DECK_TOP/BOT, LAUNCH_ADAPTER_RING, DISH, ST_1/2_HOOD, RW_N_HOUSING, OBC_MODULE, BATTERY_PACK, PCDU_UNIT); missing parts are skipped.
- Cross-refs: SrdSatelliteRenderer.satelliteRoot, SrdInspectionController ([E]), SrdCinematicDirector shot 3/4, SrdExplodedViewControllerTests.
- Observations: `InitializeParts` runs from Start and retries in Update until satelliteRoot exists — but `_initialized` is set even when the root exists with zero matched parts, so a placeholder-only scene never retries after the real GLB arrives (not a runtime path today) (SrdExplodedViewController.cs:54-87, 114-125).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdCinematicDirector.cs (207 lines) [tracked]
- Purpose: [P] autonomous 4-shot presentation tour (whole-satellite overview → solar reveal → exploded avionics → wheel-deck detail) with a gentle pan.
- Key exports/symbols: `isCinematicActive`, `shotDuration` (8 s), `ToggleCinematicTour()`.
- Contracts/invariants: rig rotation writes are routed through SrdInspectionController (SetManualOrientation/AddYawOffset) when present; falls back to a private child pivot, never `transform.Rotate` on the shared rig; leaving the tour restores WholeSatellite preset, neutral orientation, collapsed exploded view.
- Cross-refs: SrdInspectionController, SrdExplodedViewController, SrdKeyOwnership (P), SrdCinematicDirectorTests.
- Observations: shot cycle is hard-coded `% 4`; adding a shot requires editing both ApplyShot and the modulo (SrdCinematicDirector.cs:92, 170-205).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdGroundTrackCones.cs (183 lines) [tracked]
- Purpose: [G] ground-station LOS cones + uplink beam drawn from `Earth_PLACEHOLDER` to the S-band dish; AOS detection by display-space distance < 0.45 m.
- Key exports/symbols: `GroundStation` struct and 3-entry `stations` list (Bangalore ISTRAC 13.03/77.51, Svalbard 78.23/15.40, Wallops 37.94/−75.46), `IsInContact`, `ActiveStationName`, `ToggleGroundCones()`.
- Contracts/invariants: stations are placed on the earth sphere by lat/lon spherical mapping; contact threshold is a DISPLAY-space constant, not orbital geometry.
- Cross-refs: SrdSatelliteRenderer.DishTransform, Earth_PLACEHOLDER (Main.unity), SrdGroundTrackConesTests (geodetic ranges), SrdInspectionController ([G]).
- Observations: despite the name there are no CONES — each station is a LineRenderer beam enabled only during contact; `coneHalfAngleDeg` is never used (SrdGroundTrackCones.cs:30-33, 107-121). Contact is distance-to-dish < 0.45 m in a scene where the earth sphere is radius 40 — stations sit 40 m from origin while the dish is near origin, so contact can never fire in the committed scene unless the earth scale changes (SrdGroundTrackCones.cs:85-100, 148).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdSpaceWeatherEnvironment.cs (254 lines) [tracked]
- Purpose: [W] SAA radiation-zone ellipsoid, polar auroral rings, solar-wind particle cone, driven by `state.spaceWeather` (kp, SAA, X-ray class).
- Key exports/symbols: `showSpaceWeather`, `highKpThreshold` (5.0), `severeKpThreshold` (7.0, unused), `IsInsideSaa`, `CurrentKp`, `ToggleSpaceWeather()`.
- Contracts/invariants: kp modulates aurora colour/alpha and particle rate; SAA pulse only while `isInSaaRegion`; defaults when no spaceWeather block (kp 2.0, class A).
- Cross-refs: SrdSatelliteRenderer.CurrentDisplayedState, Earth_PLACEHOLDER, SrdInspectionController ([W]), SrdSpaceWeatherEnvironmentTests (thresholds/colours).
- Observations: `severeKpThreshold` is dead — `UpdateEnvironment` only tests `>= highKpThreshold` and scales linearly by kp/9, so the G3 tier has no distinct behaviour (SrdSpaceWeatherEnvironment.cs:26-27 vs 226-232).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdMagneticTorquerVisualizer.cs (169 lines) [tracked]
- Purpose: [B] dipole-moment, B-field, and τ = m × B torque vectors from `state.magnetorquers` + latitude.
- Key exports/symbols: `showTorquers`, `dipoleVectorScale`/`bFieldVectorScale`/`torqueVectorScale`, `ToggleTorquers()`.
- Contracts/invariants: sums active torquer dipole by axis; synthesizes a fallback dipole (0.5, 0.2, 0) when telemetry dipole is near zero; B approximated as normalized (cos(lat)*0.3, sin(lat)*0.6, 0.1).
- Cross-refs: OrbitDeckState.RdwMagnetorquer, SrdInspectionController ([B]), SrdMagneticTorquerVisualizerTests.
- Observations:
  - The fallback dipole is applied whenever the summed dipole is small — the vector then shows a FICTIONAL desaturation torque even with all torquers inactive; the display cannot distinguish "no torque" from "synthetic demo torque" (SrdMagneticTorquerVisualizer.cs:140-147).
  - `showTorquers` default true but lines are enabled by default; Toggle only flips `enabled` — after the first toggle off/on the fallback still drives them (fine) (SrdMagneticTorquerVisualizer.cs:90-97).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdPropulsionPlumeVisualizer.cs (208 lines) [tracked]
- Purpose: plume particle systems on THRUSTER_1..4 driven by `valveState=="Open"` or `thrustN>0.01`, plus [X] manual 1.5 s test burn.
- Key exports/symbols: `showPlumes`, plume settings, `IsFiring`, `TriggerManualBurn(float duration=1.5f)`.
- Contracts/invariants: manual burn sets `_isFiring` synchronously (pinned by test); `_isFiring = telemetryFiring && showPlumes` in Update; emission toggled + Play/Stop per nozzle.
- Cross-refs: SrdSatelliteRenderer.satelliteRoot (THRUSTER_1..4 lookup), SrdInspectionController ([X]), SrdPropulsionPlumeVisualizerTests.
- Observations: `plumeExhaustColor` is declared but never used; only core colour feeds the material (SrdPropulsionPlumeVisualizer.cs:22-23 vs 63-66).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdSunIlluminationController.cs (131 lines) [tracked]
- Purpose: [L] rotates the directional sun to track solar incidence and drops intensity/colour + ambient in eclipse; studio 3-point fallback.
- Key exports/symbols: `isOrbitTrackingLighting`, `directSunIntensity` (1.35), `earthshineIntensity` (0.12), `ToggleLightingMode()`.
- Contracts/invariants: finds the first directional Light in Awake; eclipse → earthshine colour/intensity and near-black ambient; studio mode → fixed Euler (−35,−45,0).
- Cross-refs: SrdSatelliteRenderer.CurrentDisplayedState, Main.unity Sun, SrdSunIlluminationControllerTests.
- Observations: the sun rotation uses `sunAzimuth = sunAngle - 90` as an EULER Y while the web twin derives a vector — a visual approximation, not parity; not tested (SrdSunIlluminationController.cs:100-106).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdGuidanceVectors.cs (188 lines) [tracked]
- Purpose: [U] body axes + Sun/Nadir/Velocity guidance vectors anchored to the bus.
- Key exports/symbols: `showVectors`, axis/vector lengths, aerospace colours, `IsShowingVectors`, `ToggleGuidanceVectors()`.
- Contracts/invariants: world dirs transformed into bus local via `Quaternion.Inverse(bus.rotation)`; velocity scaled by v/7.59 clamped 0.5–1.5; non-finite sun angle falls back to 45°.
- Cross-refs: SrdSatelliteRenderer.BusTransform, SrdInspectionController ([U]), SrdGuidanceVectorsTests (defaults/colours).
- Observations: the "Sun vector" is `(cos θ, 0.35, sin θ)` from solarArrays[0].sunAngleDeg — a decorative direction, not the twin's actual sun line; the "Velocity vector" is world `Vector3.forward`, not the orbital velocity direction (SrdGuidanceVectors.cs:147-185).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdConstellationFleetVisualizer.cs (183 lines) [tracked]
- Purpose: [O] six formation marker cubes orbiting a display-volume ring with inter-satellite laser lines and labels.
- Key exports/symbols: `showConstellation`, `constellationSatelliteCount` (6), `constellationRadius` (0.16), `IsConstellationActive`, `ToggleConstellationView()`.
- Contracts/invariants: names array has 6 entries (OPSSAT-1, PIXXEL-01, FIREFLY-2, ORBIT-ALPHA, FLEET-05, SENTINEL-6); alternating plane offset ±15°; adjacent laser links.
- Cross-refs: SrdInspectionController ([O]), SrdConstellationFleetVisualizerTests.
- Observations: `primaryRenderer` is the only serialized reference but is never used; the six "satellites" are unrelated to any real telemetry (decorative), and `names[i % names.Length]` silently reuses names if count > 6 (SrdConstellationFleetVisualizer.cs:76-80).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdStreamHealthMonitor.cs (266 lines) [tracked]
- Purpose: [Y] badge with measured stream Hz and LIVE/DEGRADED/DROPPED state; the O(1) rolling window uses SrdReplayRingBuffer.
- Key exports/symbols: `showHealthBadge`, `liveMinHz` (8), `degradedMinHz` (2), `maxStaleSeconds` (2), `Health`, `MeasuredHz`, `StaleSeconds`, `FramesReceived`, `HasFrames`, static `ClassifyHealth(hz, staleSec, liveMin, degradedMin, maxStale)`.
- Contracts/invariants: STALENESS IS DOMINANT — stale > maxStale ⇒ Dropped regardless of Hz; otherwise Hz ≥ live → Live, ≥ degraded → Degraded, else Dropped (pinned at boundaries by SrdStreamHealthMonitorTests); clock-skew guard clamps `now` to last frame time.
- Cross-refs: SrdConnection.OnMirrorState, SrdReplayRingBuffer (reuse), SrdInspectionController ([Y]), SrdDesktopPlayGate.
- Observations: `FRAME_WINDOW_CAPACITY = 256` is 25.6 s at 10 Hz — far more than the 5 s window needs; fine, but the badge will report a rate over a 5 s prune window regardless (SrdStreamHealthMonitor.cs:56, 176-193).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdEarthAtmosphere.cs (383 lines) [tracked]
- Purpose: procedural Earth albedo texture + atmosphere limb shell + cloud shell; earth rotation tracks the sub-satellite point (SSP) when available.
- Key exports/symbols: `textureResolution` (512), `orbitalDriftSpeedDegPerSec`, `trackSubSatellitePoint`, static `SurfaceDirectionRad/Deg`, static `TrackingRotationDeg(lat, lon)`.
- Contracts/invariants:
  - SSP mapping x=cos(lat)cos(lon), y=sin(lat), z=cos(lat)sin(lon); `TrackingRotationDeg` = FromToRotation(surfaceDir, +Y), latitude clamped ±89.5° so the poles stay finite (pinned by SrdEarthAtmosphereTests: unit quaternion, brings SSP to nadir, no NaN at poles).
  - Earth texture is a static cache keyed on (resolution + 6 colours) with reference counting — identical instances share one texture; last user destroys it.
  - Textures are HideAndDontSave; cloud deck is quarter-res.
- Cross-refs: SrdSatelliteRenderer.CurrentDisplayedState (lat/lon), Earth_PLACEHOLDER, SrdEarthAtmosphereTests.
- Observations: SSP tracking `Slerp`s the transform's WORLD rotation; the earth placeholder is also SrdGroundTrackCones'/SpaceWeather's parent transform, so cone/station world positions spin with the earth — intended, but the cone contact math uses those moving positions in display space, coupling two visual systems (SrdEarthAtmosphere.cs:87-105).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/SrdVolumetricOnboarding.cs (304 lines) [tracked]
- Purpose: five-card 3-D onboarding stack + persistent help overlay for the SRD path (no 2-D screen to host guidance).
- Key exports/symbols: `showOnboardingOnStart`, `cardPosition`, `CardCount`, `CurrentCardIndex`, `IsOnboardingVisible`, `IsHelpVisible`, `ShowOnboarding`, `DismissOnboarding`, `NextCard`, `PreviousCard`, `ToggleHelp`, static `GetCardTitle/GetCardBody(int)`.
- Contracts/invariants: safe-zone text x∈[-0.17,0.17] m, y∈[0,0.146], z=0.065; `?`/F1 toggle help, N/Enter next, Esc dismiss; only reads keys the router does not own (F1 is ALSO read by SrdDesktopOverlay's Update — both listen deliberately, one toggles the IMGUI card and one this 3-D card → F1 flips both panels at once on the desktop path).
- Cross-refs: SrdDesktopOverlay (F1), SrdKeyOwnership, Main.unity ([SatelliteRig]).
- Observations:
  - The hotkey text in card 3 claims "[1-5] Fault injection" but only 1–4 exist (and 0 clears); stale copy (SrdVolumetricOnboarding.cs:69).
  - F1 is read here AND in SrdDesktopOverlay.Update (SrdDesktopOverlay.cs:66-69) — both fire on one press; on desktop the user sees the IMGUI help card and the 3-D help card toggle together (double-handling the key-ownership rule exists to prevent) (SrdVolumetricOnboarding.cs:167-170).

### unity-srd-viewer/Assets/Scripts/OrbitDeck/Editor/OrbitDeck.SrdViewer.Editor.asmdef (18 lines) [tracked]
- Purpose: editor-only assembly for `SrdProjectSetup`; references OrbitDeck.SrdViewer; includePlatforms Editor.

### unity-srd-viewer/Assets/Scripts/OrbitDeck/Editor/SrdProjectSetup.cs (71 lines) [tracked]
- Purpose: one-click menu applying Sony quickstart Player settings (Mono backend, VSync 0) and logging reminders for Active Input Handling and GLB/SRDisplayManager presence.
- Key exports/symbols: `SrdProjectSetup.Apply()` under menu "OrbitDeck/SRD Viewer/Apply Sony SRD project settings".
- Contracts/invariants: no public API for Active Input Handling — verify-only; `SetScriptingBackend(BuildTargetGroup.Standalone, Mono2x)`; `QualitySettings.vSyncCount = 0`; warns when satellite.glb or SRDisplayManager.prefab is missing.
- Cross-refs: SrdSceneBuilder.ApplyPlayerSettings (mirrors it), SETUP.md.
- Observations: hard-codes `D:\OrbitDeck\src\web\public\models\satellite\satellite.glb` in the reminder string — machine-specific path (SrdProjectSetup.cs:60).---

## unity-srd-viewer — editor tooling (Assets/Editor/, Assets/Scripts/OrbitDeck/Editor/)

### unity-srd-viewer/Assets/Editor/SrdBuild.cs (56 lines) [tracked]
- Purpose: batchmode player builder — `BuildPipeline.BuildPlayer` for `Assets/Scenes/Main.unity` to `D:/OrbitDeck/tmp-unity/build/OrbitDeckSRD.exe` (Windows x64).
- Key exports/symbols: `OrbitDeck.SrdViewer.BuildOrbitDeckSrd.Build()` (invoked via `-executeMethod`).
- Contracts/invariants: CLI `-buildScene/-buildPlayer` silently no-op in Unity 6 batchmode (exit 0, no player) — the explicit BuildPlayer call is the reliable path; the result is a `BuildResult` enum compared to `Succeeded`, errors logged but the process does NOT `EditorApplication.Exit(1)` on failure.
- Cross-refs: SrdProjectSetup (Mono backend), EditorBuildSettings (`m_Scenes: []` — the scene is passed explicitly, so Build Settings can stay empty).
- Observations: a failed build logs an error but leaves the batch process to exit 0 via `-quit` — a CI wrapper keying on exit code would read a broken player build as success (SrdBuild.cs:46-53).

### unity-srd-viewer/Assets/Editor/GlbImport/GlbImport.asmdef (16 lines) [tracked]
- Purpose: editor-only assembly `OrbitDeck.GlbImport`; references none (GLTFast is touched purely by reflection).

### unity-srd-viewer/Assets/Editor/GlbImport/README.md (199 lines) [tracked]
- Purpose: documents the import menu, GLTFast necessity (Unity 6 ships no glTF importer), the W104 manifest ground truth (436 nodes, 14 materials, sha256 f89d079c…d6068e, 289,656 bytes), the asset-ref scene contract, the VERIFY-AFTER-FIRST-OPEN checklist.
- Key exports/symbols: menu name, required node/material lists, manifest regeneration command (`node …/dump-manifest.mjs`).
- Contracts/invariants: import scale must stay 1.0; missing REQUIRED node = hard error, no asset ref written; material contract warn-only; the doc quotes `"com.unity.gltfast": "7.5.0"` as the manifest line to add — the COMMITTED Packages/manifest.json now uses the git URL `com.atteneder.gltfast` (github #openupm), so this line is stale relative to the tree.
- Cross-refs: SatelliteGlbImporter.cs, SatelliteAssetRef.cs, dump-manifest.mjs, w104-manifest.json, src/web/tests/unit/gltfPipeline.test.ts, w104ContractParity.test.ts.
- Observations: the README's "sha256 … (289,656 bytes)" matches the on-disk `Assets/Import/satellite.glb` exactly (verified this read) — the bytes are consistent even though the package-install instruction is stale (README.md:62-67 vs Packages/manifest.json:10).

### unity-srd-viewer/Assets/Editor/GlbImport/SatelliteAssetRef.cs (47 lines) [tracked]
- Purpose: ScriptableObject contract asset written only after a passing W104 verification; the one place SceneBuilder finds the real satellite.
- Key exports/symbols: `satelliteAsset` (Object), `assetSha256`, `requiredNodes[]`, `materialContract[]`, `verified`, `verifiedAtUtc`; CreateAssetMenu "OrbitDeck/SRD Viewer/Satellite Asset Ref".
- Contracts/invariants: SceneBuilder must instantiate `satelliteAsset` at local scale 1 and assign its root to SrdSatelliteRenderer.satelliteRoot; null asset = keep placeholder. Lives in the Editor asmdef on purpose (never needed by a build).
- Cross-refs: SatelliteGlbImporter.WriteRef, SatelliteRigAdder, SrdSatelliteWiringTests, Assets/Import/SatelliteAssetRef.asset (verified:1, sha256 f89d079c…).

### unity-srd-viewer/Assets/Editor/GlbImport/SatelliteGlbImporter.cs (682 lines) [tracked]
- Purpose: the "Import Satellite GLB + Verify W104" menu — sha256 guard vs manifest, deterministic reimport at scale 1.0 (GLTFast reflection path or ModelImporter fallback), W104 node verification on a live walk with manifest fallback, warn-only material check, then writes Satellite.prefab + SatelliteAssetRef.asset.
- Key exports/symbols: `ImportAndVerify()`, `ConvertPrefabsMaterials()` ("Convert Satellite Materials to URP Lit"), `REQUIRED_NODES` (12), `MATERIAL_CONTRACT` (6), `ApplyGltfastImportSettings`, `ApplyLegacyModelImportSettings`, `InstantiateAsset`, `Walk`, `VerifyNodes`, `VerifyManifestNodes`, `WritePrefabAndRef`, `WriteRef`, `LoadManifest`, `ManifestNodeSet`, `Sha256File`, `FindGltfType`, `SetField`/`GetFieldObject`.
- Contracts/invariants:
  - REQUIRED_NODES must stay in lockstep with src/web/tests/unit/gltfPipeline.test.ts:169-182, w104-manifest.json, SatelliteRigAdder and SrdSceneBuilder (cross-language enforced by src/web/tests/unit/w104ContractParity.test.ts).
  - sha256 mismatch → refuse, log the exact regeneration command.
  - Missing GLTFast → fail loud with the manifest line; the walk falls back to the Node-dumped manifest of the SAME bytes (sound because the sha256 guard passed).
  - GLTFast types only via reflection → asmdef keeps zero package references.
- Cross-refs: w104-manifest.json (generatedAt 2026-10-14T07:44:25Z, 436 nodes, 14 materials), Assets/Import/SatelliteAssetRef.asset, SceneBuilder lane, dump-manifest.mjs.
- Observations:
  - `ManifestNodeSet` parses the `"nodes": [` array with string splitting on ',' — node names themselves contain commas? (they do not today: names like `MLI_TAPE_HORIZ_POSY_0.45`), but a future node name containing a comma or bracket would silently corrupt the fallback set (SatelliteGlbImporter.cs:614-631).
  - `LoadManifest` reads only `sourceSha256`/`importedCopySha256` by naive string search; it never verifies `importedCopySha256` equals the file it is about to import (only the manifest's source hash), so a manifest with a stale importedCopySha256 is undetected (SatelliteGlbImporter.cs:589-611).

### unity-srd-viewer/Assets/Editor/GlbImport/dump-manifest.mjs (137 lines) [tracked]
- Purpose: authoring-time Node tool — byte-copies `src/web/public/models/satellite/satellite.glb` to `Assets/Import/satellite.glb`, dumps node+material names via @gltf-transform (resolved from src/web/node_modules), writes `w104-manifest.json`; exits 1 on copy corruption or missing REQUIRED nodes.
- Key exports/symbols: `REQUIRED_NODES` (12), `MATERIAL_CONTRACT` (6), `sha256()`, `main()`.
- Contracts/invariants: the REQUIRED list must stay in lockstep with the web test (comment says so); manifest paths are forward-slash repo-relative (portable Windows/POSIX); exit code is the drift gate.
- Cross-refs: SatelliteGlbImporter.cs, w104-manifest.json, src/web scripts/optimize-satellite-glb.mjs (same toolchain).
- Observations: regenerating the manifest rewrites `generatedAt` every run — a no-op re-run produces a diff; harmless but noisy (dump-manifest.mjs:103).

### unity-srd-viewer/Assets/Editor/SceneBuilder/SceneBuilder.asmdef (23 lines) [tracked]
- Purpose: editor-only assembly `OrbitDeck.SceneBuilder`; references OrbitDeck.SrdViewer, Editor, GlbImport + URP Runtime/Editor/Core Runtime assemblies.

### unity-srd-viewer/Assets/Editor/SceneBuilder/README.md (161 lines) [tracked]
- Purpose: documents the procedural scene builder — menus, created hierarchy/assets, player settings, optional SRD manager handling, expected console checklist, CONFIRMED vs VERIFY-AFTER-FIRST-OPEN URP API ledger.
- Key exports/symbols: menu table, scene tree, asset list, verification blocks.
- Contracts/invariants: "Do not commit a generated Main.unity" (README:12) — but `Assets/Scenes/Main.unity` IS committed and the EditMode tests read its YAML (SrdDesktopAndSceneTests), so the doc and the tree disagree; the committed scene is now the artefact under test.
- Cross-refs: SrdSceneBuilder.cs, MainSceneFixup, SatelliteRigAdder, Main.unity.
- Observations: the README claims `UniversalRenderPipelineAsset.renderers` is a `List<UniversalRendererData>` with `asset.renderers.Add(...)` — the shipped SrdSceneBuilder uses `rendererDataList` + `LoadBuiltinRendererData`, so README item 1 under VERIFY is stale (README.md:124-128 vs SrdSceneBuilder.cs:198-226). It also lists `PlayerSettings.activeInputHandler` as CONFIRMED while SrdSceneBuilder's own comment says no such API exists in Unity 6 (README.md:113 vs SrdSceneBuilder.cs:305-314).

### unity-srd-viewer/Assets/Editor/SceneBuilder/SrdSceneBuilder.cs (641 lines) [tracked]
- Purpose: one-click deterministic demo-scene builder — URP pipeline + renderer + quality wiring, Sony Player settings, fresh scene (Main Camera, Sun, ambient, SRD_Verifier_Root, starfield, Earth placeholder, optional SRDisplayManager), save to Main.unity, self-verify + reload persistence check.
- Key exports/symbols: `BuildDemoScene()`, `ResetUrpSettingsOnly()`, `SATELLITE_REQUIRED_NODE_NAMES` (12), `EnsureUrpAssets`, `WritePipelineToAllQualityLevels`, `ApplyPlayerSettings`, `CreateMainCamera`, `CreateSun`, `ConfigureAmbient`, `CreateBootstrapRoot` (URL http://localhost:4000, room srd-demo), `EnsureMaterials`, `CreateStarfield` (2000-star burst, r=150 shell), `CreateEarthPlaceholder` (r=40 at y=-40), `TryAddSrDisplayManager`, `VerifyScene`, `ReloadAndVerifyPersistence`, `EnsureFolder`.
- Contracts/invariants:
  - URP 17 asset creation: `UniversalRenderPipelineAsset.Create()` then `LoadBuiltinRendererData(RendererType.UniversalRenderer)` because `Create()` leaves a transient renderer and `CreatePipeline()` returns null → player build "Default Renderer is missing" (source-cited lines in comments).
  - Pipeline must be assigned to GraphicsSettings.defaultRenderPipeline, QualitySettings.renderPipeline AND all levels' `customRenderPipeline` (serialized QualitySettings.asset) or the build fails with mixed-pipeline quality levels.
  - Sony SRD manager present → its stereo cameras replace the builder's Main Camera (no double render); starfield uses an emission BURST because MainModule.startCount was removed in Unity 6.
  - Persistence re-verify reopens the saved scene (non-fatal on failure).
- Cross-refs: SrdViewerBootstrap, MainSceneFixup, SatelliteRigAdder, SRDisplayManager prefab (gitignored plugin), QualitySettings.asset (all 6 levels already carry the pipeline guid `a74d7de4…` in the committed settings), w104ContractParity.
- Observations:
  - `SATELLITE_REQUIRED_NODE_NAMES` is declared and documented as "used by VerifyScene so the checklist can assert the satellite is wired", but nothing in the file references it — the scene verification never checks the satellite or node names, and `CreateSatelliteRig` (referenced by test comments) does not exist in the file at all. The committed Main.unity's satellite comes from SatelliteRigAdder, not this builder (SrdSceneBuilder.cs:52-76, 531-563; SrdSatelliteWiringTests.cs:6).
  - `ReloadAndVerifyPersistence` logs PASS/FAIL but never fails the build — a lost scene save downgrades confidence only (SrdSceneBuilder.cs:588-618).

### unity-srd-viewer/Assets/Editor/SceneBuilder/MainSceneFixup.cs (107 lines) [tracked]
- Purpose: post-hoc scene fixup — restores desktop controllers + a post-processing volume onto Main Camera/Main.unity after the SRD-manager camera-removal path dropped them, and attaches the display-only subsystem components to [SatelliteRig].
- Key exports/symbols: `EnsureDesktopControllers()`, `EnsureSubsystemComponents()`; both open Main.unity, mutate, mark dirty, save.
- Contracts/invariants: idempotent (component-exists checks); volume uses Assets/DefaultVolumeProfile.asset; the subsystem list is the 13 display-only components asserted by the EditMode scene tests.
- Cross-refs: Main.unity, SrdDesktopAndSceneTests (expects those components serialized), SrdSceneSmokeGate (13 vs 12 lists differ — smoke gate lists 12, this adds 13 including SrdPropulsionPlumeVisualizer, ThermalLegend, Constellation, GuidanceVectors, FlightGauges).
- Observations: `EnsureSubsystemComponents` looks up the rig via `GameObject.Find("[SatelliteRig]")` (active objects only) right after opening a scene — the same active-scene pitfall the file's sibling comment warns about for the camera; a deactivated rig would be reported missing (MainSceneFixup.cs:78-79).

### unity-srd-viewer/Assets/Editor/SceneBuilder/SatelliteRigAdder.cs (184 lines) [tracked]
- Purpose: idempotent menu "Ensure Satellite In Scene" + batchmode entry `EnsureSatelliteInSceneBatch` — adds [SatelliteRig] with SrdSatelliteRenderer + four components + the real satellite from SatelliteAssetRef, ensures a PostProcessingVolume, saves in batchmode.
- Key exports/symbols: `EnsureSatelliteInScene()`, `EnsureSatelliteInSceneBatch()`, `REQUIRED_NODE_NAMES` (12), `REQUIRED_NODE_COUNT=12`, `EnsurePostProcessingVolume()`, `CountW104Nodes`.
- Contracts/invariants: refuses to build the rig when SatelliteAssetRef is missing/unverified/asset-null (logs, does NOT modify the scene); instance stays at local scale 1; worldUnitsPerMeter 0.055; existing renderer → verify wiring + node count and save only in batchmode.
- Cross-refs: SatelliteAssetRef.asset (verified:1), Main.unity ([SatelliteRig] is serialized with 20 components — this adds 5, MainSceneFixup adds the rest), SrdSatelliteWiringTests, SrdSceneSmokeGate (12 W104 nodes under the root).
- Observations:
  - `CountW104Nodes` compares names ORDINALLY against the 12 required — the prefab's nodes match exactly, but the function reports only a count and never fails when < 12 (the error path is only a log) (SatelliteRigAdder.cs:144-157, 167-182).
  - The rig it builds has only renderer + inspection + callouts + simulator + audio; the remaining display components depend on MainSceneFixup — running this menu alone on a fresh scene yields a rig that fails the smoke gate's 12-subsystem assertion (SrdSceneSmokeGate.cs:239-264).

### unity-srd-viewer/Assets/Editor/SceneBuilder/SrdDesktopPlayGate.cs (240 lines) [tracked]
- Purpose: batchmode PLAY-mode gate — enters play for 180 frames and asserts Main Camera alive/enabled/URP-Base, orbit controller attached + at hero pose (5 cm) + aimed at focus (dot>0.99), fallback controller attached, simulator produced a displayed state, replay buffered ≥10 frames, and no error logs (filtered for known-benign licensing/404/network noise).
- Key exports/symbols: `SrdDesktopPlayGate.Run()` (menu + `-executeMethod`), `PLAY_FRAMES=180`, `MIN_REPLAY_FRAMES=10`, `MAX_IDLE_POLLS=1200`, `Evaluate()`.
- Contracts/invariants: exits 0/1 via EditorApplication.Exit; the tightened aim check replaces the old 1.5 m tolerance that hid the yaw-sign defect.
- Cross-refs: Main.unity, SrdDesktopCameraController, SrdTelemetrySimulator, SrdTelemetryReplayRecorder; documented invocation path D:\Unity\Editor\6000.6.5f1.
- Observations: error-log filtering suppresses any message containing "404" or "Failed to connect to localhost" — a real HTTP 404 bug logged during play would be silently tolerated (SrdDesktopPlayGate.cs:200-212).

### unity-srd-viewer/Assets/Editor/SceneBuilder/SrdReplayDemoLauncher.cs (119 lines) [tracked]
- Purpose: editor menu (Ctrl+Shift+R) that opens Main.unity, enters play, waits for ≥30 recorded frames, enters replay and scrubs back 15, logging a PASS line; 45 s timeout.
- Key exports/symbols: `RunReplayDemo()` (MenuItem "OrbitDeck/SRD Viewer/Run Replay Demo %#R"), `PollForFrames`, `StopWaiting`.
- Contracts/invariants: never modifies the committed scene; requires play stopped to start; timeout logs an error but does not fail anything (editor-only demo).
- Cross-refs: SrdTelemetryReplayRecorder, SrdTelemetrySimulator (fills frames when offline).

### unity-srd-viewer/Assets/Editor/SceneBuilder/SrdSceneSmokeGate.cs (295 lines) [tracked]
- Purpose: batchmode scene smoke gate — opens Main.unity and asserts URP assigned, required GameObjects (SRD_Verifier_Root, [SatelliteRig], Earth_PLACEHOLDER, Starfield, Camera, PostProcessingVolume+Bloom), ≥2 directional lights with max intensity ≥3.0, bootstrap config, SrdSatelliteRenderer + satelliteRoot with >100 meshes and all 12 W104 nodes, ApplyState runs without throwing, and all 12 subsystem components present on the rig.
- Key exports/symbols: `SrdSceneSmokeGate.Run()`, `REQUIRED_W104_NODES`, local `Check()`.
- Contracts/invariants: exits 1 in batchmode on any failure (EditorApplication.Exit(1)); the 12-subsystem check was added 2026-10-20 because the header previously claimed checks that lived only in comments.
- Cross-refs: Main.unity, DefaultVolumeProfile.asset (Bloom), SrdSatelliteRenderer.ApplyState, QUICKSTART.md verification commands.
- Observations:
  - The gate requires "FillLight (secondary directional light)" and "Primary sun intensity ≥ 3.0", but the committed Main.unity was found to contain ONE directional Light at intensity 1.2, and the Bloom profile has `intensity.value = 0` with `threshold 0.9` — so this gate's own checks (Bloom intensity ≥ 0.7, two directional lights, max intensity ≥ 3.0) cannot pass against the committed scene as read. Either the gate is red at HEAD or the scene was regenerated after these gates were last run (SrdSceneSmokeGate.cs:108-139 vs Main.unity:3012-3029, DefaultVolumeProfile.asset:118-130). This is a drift risk between the gate and the shipped scene; not verified by running Unity.
  - `EditorApplication.Exit` only fires in batchmode; in the editor a failure just logs errors (SrdSceneSmokeGate.cs:271-292).

## unity-srd-viewer — EditMode tests (Assets/Tests/EditMode/)

### unity-srd-viewer/Assets/Tests/Tests.asmdef (26 lines) [tracked]
- Purpose: test assembly `OrbitDeck.SrdViewer.Tests` — Editor-only, references OrbitDeck.SrdViewer, Editor, GlbImport, UnityEngine.TestRunner/UnityEditor.TestRunner; precompiled nunit.framework.dll; defineConstraints UNITY_INCLUDE_TESTS; autoReferenced false.

### unity-srd-viewer/Assets/Tests/README.md (108 lines) [tracked]
- Purpose: run instructions + what green proves (compilation of the runtime assembly + pure logic) + wire-framing reference + known gaps.
- Key exports/symbols: command lines (batchmode runTests EditMode), per-file test counts (MiniJsonTests 25, SrdFlirPaletteTests 11, OrbitDeckStateDataModelTests 17 — total 53).
- Contracts/invariants: the suite deliberately does NOT assert SrdConnection frame handling (protocol lane covers it), status colours (in flux), or rendering; it proves compile + logic.
- Observations: the doc's count (53) predates the current tree — the TestResults XML artefacts record 140 (2026-10-20) and 136 (2026-11-04) passed; the README table covers only 3 of 26 test files, so its "Total: 53" is a stale snapshot (Assets/Tests/README.md:99-108 vs TestResults-signal2.xml).

### unity-srd-viewer/Assets/Tests/EditMode/MiniJsonTests.cs (575 lines) [tracked]
- Purpose: 25-test parser/serializer suite — Engine.IO open, bare type digits as numbers, EVENT array, nested state shapes, strings/escapes/unicode, numbers, literals, arrays, empties, whitespace (incl. the 2026-11-04 fix pin), realistic mirror-state round-trip, malformed input never throws / silently under-parses.
- Key exports/symbols: `AssertAs<T>` helpers (NUnit 1.8 returns void for IsInstanceOf<T>); `BuildRealisticMirrorStateArg`.
- Contracts/invariants: pins the framing contract (caller strips type chars), the whitespace-after-colon fix (would have degraded pretty JSON to 0.0), and the degrade-don't-throw policy for malformed input.
- Cross-refs: MiniJson.cs, tools/srd-protocol-check/README.md (wire reference).
- Observations: `Parse_SocketIoEventFrame_MirrorStateNameAndArgs` calls `MiniJson.Parse(frame.Substring(2))` — the LEGACY off-by-one parse. It happens to parse because Substring(2) of `42[...` yields `[...` for a frame starting "42"; but it documents the shipped-bug offset instead of the current `rest.Substring(1)` contract, contradicting the file's own header comment ("rest.Substring(2)") and the SrdConnection fix (MiniJsonTests.cs:97-130).

### unity-srd-viewer/Assets/Tests/EditMode/OrbitDeckStateDataModelTests.cs (498 lines) [tracked]
- Purpose: pins the C# model against an independent JSON literal built from the exact wire keys — envelope, orbit scalars, attitude, 4 wheels, trackers, propulsion/battery/rf, thermal, solar, alarms (optional suggestedAction), by-id helpers, null arrays, lean-model tolerance (undeclared fields ignored), and JsonUtility's default-instance semantics for missing nested objects.
- Key exports/symbols: `WireJson` const; `Deserialize()`; `Helpers_*` tests.
- Contracts/invariants: a typo in any wire field name in OrbitDeckState.cs fails here; missing arrays stay null; missing nested [Serializable] objects materialise as DEFAULT instances (not null) — the test records the 52/53-run discovery.
- Cross-refs: OrbitDeckState.cs, src/web/src/types/satellite.ts, server mirror_state envelope.

### unity-srd-viewer/Assets/Tests/EditMode/SrdAudioManagerTests.cs (56 lines) [tracked]
- Purpose: audio defaults in range and mute toggles.
- Observations: asserts only property defaults — the synthesis path (OnAudioFilterRead) is untested.

### unity-srd-viewer/Assets/Tests/EditMode/SrdCinematicDirectorTests.cs (57 lines) [tracked]
- Purpose: director starts standby with shotDuration ≥ 4 s and toggles state cleanly.
- Observations: SetUp adds SrdInspectionController + ExplodedViewController without a renderer; ToggleCinematicTour's ApplyShot path touches the exploded controller only (null-safe) so the test passes, but the pan/rotation routing isn't asserted.

### unity-srd-viewer/Assets/Tests/EditMode/SrdConnectionErrorFormatTests.cs (71 lines) [tracked]
- Purpose: pins `FormatServerErr` — code-only returns code, code+message "code: message", message-only "server error: …", legacy string kept, nothing → "server error".
- Observations: a payload with only `details` asserts the generic default; FormatServerErr reads `reason` as a message fallback, which the tests do not cover (SrdConnectionErrorFormatTests.cs:63-69 vs SrdConnection.cs:477).

### unity-srd-viewer/Assets/Tests/EditMode/SrdConstellationFleetVisualizerTests.cs (57 lines) [tracked]
- Purpose: 6 satellites, radius in [0.10, 0.20] m, toggle state.

### unity-srd-viewer/Assets/Tests/EditMode/SrdDesktopAndSceneTests.cs (149 lines) [tracked]
- Purpose: desktop camera defaults + hero pose reset + aim regression guard; display fallback reference resolution; overlay defaults; YAML-text assertions that the committed Main.unity contains Main Camera/tag/three controllers and every subsystem/root name.
- Cross-refs: Main.unity (text scan, not scene load), SrdDesktopCameraController, SrdDisplayFallbackController.
- Observations: the scene assertions are substring checks on YAML — they prove a name string exists, not that the component is attached to the right object or enabled (e.g. "SrdSatelliteRenderer" appears anywhere in the file satisfies the test) (SrdDesktopAndSceneTests.cs:117-147).

### unity-srd-viewer/Assets/Tests/EditMode/SrdEarthAtmosphereTests.cs (118 lines) [tracked]
- Purpose: SSP pure-math proofs — unit surface directions, axis mapping, TrackingRotation brings SSP to +Y, poles clamp to no-NaN near-nadir, component attaches.

### unity-srd-viewer/Assets/Tests/EditMode/SrdExplodedViewControllerTests.cs (58 lines) [tracked]
- Purpose: defaults collapsed, offset in (0.02, 0.10] m, toggle flips.

### unity-srd-viewer/Assets/Tests/EditMode/SrdFlightGaugesTests.cs (62 lines) [tracked]
- Purpose: gauge defaults positioned left of -0.08, size bounds, high=green/low=red colour ordering, toggle.

### unity-srd-viewer/Assets/Tests/EditMode/SrdFlirPaletteTests.cs (149 lines) [tracked]
- Purpose: FLIR ramp web parity — exact stop colours (6 cases), midpoint lerps, BT.709 luma monotonicity across the ramp, blue-channel dip red→orange pinned as intentional web parity, non-finite mapping, clamping.
- Observations: ForStatus is deliberately excluded (removed from the palette; status hexes live in the renderer), with a rationale that a hard reference would break the test-assembly compile — a reasonable but brittle coupling boundary (SrdFlirPaletteTests.cs:25-37).

### unity-srd-viewer/Assets/Tests/EditMode/SrdGroundTrackConesTests.cs (61 lines) [tracked]
- Purpose: ≥3 stations, geodetic lat/lon ranges, cone half-angle > 20°, toggle.

### unity-srd-viewer/Assets/Tests/EditMode/SrdGuidanceVectorsTests.cs (65 lines) [tracked]
- Purpose: vector lengths calibrated, RGB axis conventions (X red, Y green, Z blue), toggle.

### unity-srd-viewer/Assets/Tests/EditMode/SrdInspectionControllerTests.cs (88 lines) [tracked]
- Purpose: preset scales (Whole ≤0.07 & >0.03, Bus > 2× Whole and ≤0.25), displayVolumeCenter in the sweet spot, toggle and SetPreset transitions.

### unity-srd-viewer/Assets/Tests/EditMode/SrdMagneticTorquerVisualizerTests.cs (57 lines) [tracked]
- Purpose: scales > 0.01, toggle.

### unity-srd-viewer/Assets/Tests/EditMode/SrdProjectSettingsTests.cs (94 lines) [tracked]
- Purpose: pins `Assets/SRDisplayUnityPlugin/Resources/SRDProjectSettings.asset` exists and carries PascalCase `BehaviorWhenNoSRDisplay: 1` + `RunWithoutSpatialRealityDisplay: 1`, and NOT the camelCase spellings that Unity silently ignored (the force-quit defect).
- Contracts/invariants: the asset lives in the gitignored Sony plugin tree — the test therefore depends on the per-machine `.unitypackage` import.
- Cross-refs: SrdDisplayFallbackController (reflection on SRDProjectSettings), SETUP.md.
- Observations: on a checkout without the Sony plugin imported (the tracked tree has no `Assets/SRDisplayUnityPlugin/`), `SettingsAsset_ExistsOnDisk` FAILS — this test makes the EditMode suite machine-dependent despite the suite's "no display, no plugin needed" claim (SrdProjectSettingsTests.cs:38-46 vs Assets/Tests/README.md:33-41).

### unity-srd-viewer/Assets/Tests/EditMode/SrdPropulsionPlumeVisualizerTests.cs (64 lines) [tracked]
- Purpose: plume defaults, TriggerManualBurn(0) is a no-op and TriggerManualBurn(1.0) sets IsFiring synchronously.

### unity-srd-viewer/Assets/Tests/EditMode/SrdSatelliteRendererWriteColorTests.cs (301 lines) [tracked]
- Purpose: pins WriteColor behavior — thermal mode tints EVERY child renderer under BUS, glTFast property names (`baseColorFactor`/`emissiveFactor`) are written, emission intensity premultiplied into RGB with alpha 1, star-tracker lock loss preserves authored base colour, repeated ApplyState keeps the tint, and the external-override arbitration semantics (SelectRenderState, Clear, idempotency, CurrentDisplayedState fallback chain).
- Cross-refs: SrdSatelliteRenderer, SrdFlirPalette.
- Observations: the file header claims a "per-node renderer-array cache" refactor is under test, but the shipped renderer fetches `GetComponentsInChildren<Renderer>` per write — the tests assert the OBSERVABLE tint, so an allocation regression would pass (SrdSatelliteRendererWriteColorTests.cs:1-9).

### unity-srd-viewer/Assets/Tests/EditMode/SrdSatelliteWiringTests.cs (129 lines) [tracked]
- Purpose: SRD-10 proof — SatelliteAssetRef present/verified/non-empty sha; instantiating satelliteAsset yields a GameObject with >100 MeshRenderers, root scale 1, and all 12 W104 node names.
- Cross-refs: SatelliteAssetRef.asset, w104ContractParity, SrdSceneBuilder comment claims.
- Observations: the second test `Assert.Ignore`s when the ref asset is absent — silent skip on a machine where the import menu never ran, while the FIRST test fails instead; the pair's behavior is inconsistent (SrdSatelliteWiringTests.cs:52-74).

### unity-srd-viewer/Assets/Tests/EditMode/SrdSpaceWeatherEnvironmentTests.cs (58 lines) [tracked]
- Purpose: kp thresholds 5/7, alpha channels > 0.1, toggle.

### unity-srd-viewer/Assets/Tests/EditMode/SrdStreamHealthMonitorTests.cs (76 lines) [tracked]
- Purpose: pins LIVE/DEGRADED/DROPPED boundaries, staleness dominance, defaults (live>degraded>0, maxStale>0, starts Dropped).

### unity-srd-viewer/Assets/Tests/EditMode/SrdSubsystemCalloutsTests.cs (58 lines) [tracked]
- Purpose: callout defaults (alpha > 0.5) and toggle.

### unity-srd-viewer/Assets/Tests/EditMode/SrdSunIlluminationControllerTests.cs (55 lines) [tracked]
- Purpose: orbit tracking default, direct intensity > 1 and > 3× earthshine, toggle.

### unity-srd-viewer/Assets/Tests/EditMode/SrdTelemetryReplayRecorderTests.cs (218 lines) [tracked]
- Purpose: ring buffer order/eviction/clear/out-of-range throws; recorder starts live+empty; empty history cannot enter replay; scrub clamps at both edges; live frames record while pinned; ring overflow clamps to new oldest; capacity resize keeps cursor valid; exit/Stop release renderer ownership idempotently.
- Cross-refs: SrdReplayRingBuffer, SrdSatelliteRenderer override API.

### unity-srd-viewer/Assets/Tests/EditMode/SrdTelemetrySimulatorTests.cs (153 lines) [tracked]
- Purpose: nominal init, independent fault toggles, ShouldYieldToLive truth table, demo frames recorded through the production seam and replayable in order, ClearAllFaults resets flags AND accumulated physics, and the UTC-epoch freshness window (boundary, stale, future/NaN/Inf rejection).

### unity-srd-viewer/Assets/Tests/EditMode/SrdThermalLegendTests.cs (47 lines) [tracked]
- Purpose: legend on right (x > 0.08), height in (0.04, 0.14), default shown.

## unity-srd-viewer — project docs, launcher, test artefacts

### unity-srd-viewer/QUICKSTART.md (125 lines) [tracked]
- Purpose: operator quickstart — architecture diagram (gateway → Unity → SRD), one-click launcher, hotkey table, hardware calibration, verification commands.
- Contracts/invariants: claims "103-test Unity EditMode suite" (now 136–140 per TestResults) and "553/553 mirrors @ 10 Hz" for the harness (harness asserts fixed-client ≥10 mirrors, not 553) — stale numbers (QUICKSTART.md:112-121).
- Cross-refs: run-srd-display.ps1, SrdSceneSmokeGate, harness.mjs, self-test.mjs, w104ContractParity/unityTuningParity/dataModelFieldParity tests.

### unity-srd-viewer/SETUP.md (122 lines) [tracked]
- Purpose: setup checklist for the Unity viewer — locked decision (existing twin), completed state (2026-10-14), steps (open project, import Sony plugin, project settings, import GLB via GLTFast, scene, start host console or mock host, build, verify), failure diagnostics table, "intentionally NOT in this viewer".
- Contracts/invariants: Unity at D:\Unity\Editor\6000.6.5f1 (C: install stalled); Mono backend; GLTFast required (Unity 6 has no built-in glTF); viewer is trainee-only, never claims host seat; rooms must pre-exist (S-04).
- Observations: the "What is already done" section says the GlbImport assembly is "being fixed (in progress; verify against current code before trusting)" — a status note long overtaken by the shipped 682-line importer (SETUP.md:46-48).

### unity-srd-viewer/REVIEW.md (229 lines) [tracked]
- Purpose: static review of the pre-compile C#; documents five findings (EnqueueMain arity, `40` heartbeat, ST_1/ST_2 never bind, EndOfMessage reassembly, thread join) plus a "Verified correct" contract section and a Resolution section (2026-10-14) recording all four defects fixed in the runtime rewrite.
- Contracts/invariants: historical record; the resolution's claim "harness … exit 0 in both --legacy and fixed mode" is confirmed by the current harness (both models run in every invocation; exit 0 iff all assertions pass).
- Cross-refs: SrdConnection.cs, SrdSatelliteRenderer.cs, tools/srd-protocol-check, tools/blender/build_satellite.py (the "ST_1/ST_2 are build config keys" contract).

### unity-srd-viewer/run-srd-display.ps1 (111 lines) [tracked]
- Purpose: PowerShell launcher — checks gateway at $Server, starts the mock host for room srd-demo, launches the built player (Builds/OrbitDeckSRD.exe) or opens the Unity editor.
- Key exports/symbols: params `-Server`, `-Room`, `-LaunchMockHost`, `-OpenEditor`.
- Contracts/invariants: gateway health probe hits `$Server/health` (the server's actual liveness route is `/api/health` — this probe likely 404s against the real server and silently degrades to "not reachable", skipping the mock host); Unity exe hard-coded D:\Unity\Editor\6000.6.5f1.
- Observations: the health route mismatch means step 2 (`if ($LaunchMockHost -and $ServerOnline)`) never runs against a real OrbitDeck server unless it 200s on `/health` (run-srd-display.ps1:55-72).

### unity-srd-viewer/TestResults.xml (1,000+ lines, JUnit XML) [tracked]
- Purpose: committed Unity EditMode test run artefact (2026-10-20): 140 tests, 140 passed, 0 failed, ~0.49 s.
### unity-srd-viewer/TestResults-signal2.xml (1,000+ lines, JUnit XML) [tracked]
- Purpose: later committed run artefact (2026-11-04): 136 tests, 136 passed — 4 fewer than the October run (suite changed).
- Observations: committed test-result XML in the repo root is stale relative to the current 26 test files (130 `[Test]` + 1 TestCaseSource ≈ 136–140 with expansions); a reader cannot tell which revision each artefact belongs to beyond the timestamp (TestResults*.xml).

### unity-srd-viewer/.gitignore (25 lines) [tracked]
- Purpose: Unity-generated dirs; EULA-gated Sony plugin tree `Assets/SRDisplayUnityPlugin/` never committed (imported per machine from the .unitypackage).
- Cross-refs: SrdProjectSettingsTests (depends on that gitignored tree), .dockerignore/.hfignore (mirror Unity ignore entries).

### unity-srd-viewer/Packages/manifest.json (62 lines) [tracked]
- Purpose: package manifest — URP 17.6.0 + core, GLTFast via git URL `com.atteneder.gltfast#openupm`, test-framework 1.8.0, inputsystem 1.20.0, Burst/Collections/Mathematics, timeline, ugui, all builtin modules.
- Cross-refs: GlbImport README (says add registry `com.unity.gltfast 7.5.0` — stale), packages-lock.json (69 entries; gltfast source git, URP/test-framework builtin).
- Observations: the glTFast PACKAGE NAME is the community fork `com.atteneder.gltfast` while `FindGltfType()` probes `GltFast.GLTF`/`GLTF, GltFast.Runtime` namespaces — the fork's assembly is `glTFast` with type `GLTFast.GLTF`; the reflection probe lists "GltFast.GLTF" (capital T?) and a second chance `GLTF, GltFast.Runtime`. If neither string matches the installed fork's type name, the import menu falls back to the manifest path (sound but a silent downgrade). Not verifiable without the editor (SatelliteGlbImporter.cs:648-657).
### unity-srd-viewer/Packages/packages-lock.json (571 lines) [tracked]
- Purpose: resolved lock — 69 packages; structural read only.

### unity-srd-viewer/Assets/Scenes/Main.unity (3,4xx lines) [tracked — structured summary, not line-read]
- Purpose: the committed SRD demo scene.
- Structure (52 YAML documents): 
  - `Starfield` GameObject (ParticleSystem) at id 163661021.
  - `[SatelliteRig]` GameObject (655082900) with Transform + AudioSource + **20 serialized components**: SrdAudioManager, SrdTelemetrySimulator, SrdInspectionController, SrdSatelliteRenderer, SrdSubsystemCallouts, SrdExplodedViewController, SrdSunIlluminationController, SrdGroundTrackCones, SrdSpaceWeatherEnvironment, SrdMagneticTorquerVisualizer, SrdCinematicDirector, SrdTelemetryReplayRecorder, SrdStreamHealthMonitor, SrdPropulsionPlumeVisualizer, SrdThermalLegend, SrdConstellationFleetVisualizer, SrdGuidanceVectors, SrdFlightGauges (+ Transform + AudioSource); GUIDs all resolve to Assets/Scripts/OrbitDeck/*.cs.meta. Rig localPosition (0, 0.08, 0.065).
  - A prefab instance of `Assets/Import/Satellite.prefab` (guid 70b54ed3…) named `Satellite`, parented under the rig (m_TransformParent 655082907).
  - A prefab instance of `Assets/SRDisplayUnityPlugin/Runtime/Prefabs/SRDisplayManager.prefab` (guid 0d4a692a…, gitignored plugin) — the scene therefore references an asset absent from a fresh checkout.
  - `Sun` (one directional Light, intensity 1.2, euler ≈ (-35,-45,0) via quaternion).
  - `PostProcessingVolume` (global Volume, profile DefaultVolumeProfile.asset guid fae0653b…).
  - `SRD_Verifier_Root` + SrdViewerBootstrap (serverBaseUrl http://localhost:4000, roomId srd-demo).
  - `Earth_PLACEHOLDER` (sphere; guid b3af75f8… Earth_Placeholder.mat) and `Starfield` (guid d4be621e… Starfield.mat).
  - `Main Camera` (clearFlags SolidColor, bg 0.01/0.01/0.02) with SrdDesktopCameraController (guid 8010a964…), SrdDisplayFallbackController (77ef1fa6…), SrdDesktopOverlay (bea63d26…).
  - A RenderSettings doc (157) and one more MonoBehaviour with external GUID 172515602e62fb746b5d573b38a5fe58 — the URP `Volume` component's script GUID is resolved inline by its m_EditorClassIdentifier `Unity.RenderPipelines.Core.Runtime::UnityEngine.Rendering.Volume` (external package script; normal).
- Contracts/invariants: this scene is the artefact SrdDesktopAndSceneTests scans as text and SrdSceneSmokeGate/PlayGate load; every viewer component is present (the smoke gate's 12-subsystem list is a subset).
- Observations:
  - The SRDisplayManager prefab reference means the committed scene opens with a MISSING prefab on any checkout without the EULA plugin — Unity reports a missing-asset instance; the scene still opens but that subtree is broken (Main.unity prefab instance 871160685).
  - Scene has ONE directional light at 1.2 intensity and a Bloom profile with intensity 0 — the smoke gate's checks (secondary FillLight, intensity ≥ 3.0, Bloom intensity ≥ 0.7) would fail against these values; gate-vs-scene drift (see SrdSceneSmokeGate observation).

### unity-srd-viewer/Assets/Import/Satellite.prefab (39,591 lines) [tracked — structured summary]
- Purpose: the imported W104 satellite model — 437 GameObjects / 437 Transforms / 434 MeshRenderers, all meshes referencing `Assets/Import/satellite.glb` (guid 4f699192…), no scripts, materials via the GLB.
- Structure: a flat-ish hierarchy of named parts (root Transform `4725898113803781108` = the instance's parent target in Main.unity); names follow the Blender contract: BUS/BUS_RAIL_*; RW_1..4 + housing/fin/hub/bolts/isolators + RW_TRUSS_*; SOLAR_ARRAY_PORT/STARBOARD with PANEL_* ~96 nodes; DISH family; ST_1/ST_2 hoods, baffles, LENS, retainers, flanges; PAYLOAD_*; THRUSTER_*; BOOM_MAG_*; TORQUER_X/Y/Z; GPS_*; ANTENNA_OMNI_*; LED_BEACON.
- Contracts/invariants: W104 required 12 nodes present (manifest proves 12/12); instance root scale must stay 1 (contract); the prefab is generated by the GlbImport menu.
- Observations: 437 GameObjects vs manifest 436 nodes — one extra unnamed/root transform is expected (the prefab root); a drift check should compare name sets, not counts (Satellite.prefab vs w104-manifest.json).

### unity-srd-viewer/Assets/Import/w104-manifest.json (484 lines) [tracked]
- Purpose: machine dump of the shipped GLB — format orbitdeck.w104-manifest/1, sourceSha256 f89d079c…d6068e, 436 sorted node names, 14 materials, required + material contract lists.
- Cross-refs: SatelliteGlbImporter (sha guard + fallback node set), dump-manifest.mjs (generator), w104ContractParity.test.ts.

### unity-srd-viewer/Assets/Import/SatelliteAssetRef.asset (38 lines) [tracked]
- Purpose: the verified contract asset — satelliteAsset → Satellite.prefab (guid 70b54ed3…), assetSha256 f89d079c…, verified:1, verifiedAtUtc 2026-10-15T03:12:54Z, requiredNodes/materialContract arrays.

### unity-srd-viewer/Assets/Import/satellite.glb (binary, 289,656 bytes) [tracked]
- Purpose: exact-byte copy of the web hero GLB; sha256 f89d079c… verified against the manifest this read. Budget-relevant: under the 300 KiB CI gate (289,656 B < 307,200 B), 17,544 B headroom.

### unity-srd-viewer/Assets/URP/UniversalPipelineAsset.asset (148 lines) [tracked]
- Purpose: URP pipeline asset (`UniversalRenderPipelineAsset`); renderer list wired to `Assets/UniversalRenderer.asset`; referenced by GraphicsSettings + all 6 QualitySettings levels (guid a74d7de4…).
### unity-srd-viewer/Assets/UniversalRenderer.asset (56 lines) [tracked]
- Purpose: `UniversalRendererData` — the pipeline's renderer.
### unity-srd-viewer/Assets/UniversalRenderPipelineGlobalSettings.asset (482 lines) [tracked]
- Purpose: URP global settings (shader stripping settings, default volume profile references); structural read only.
### unity-srd-viewer/Assets/DefaultVolumeProfile.asset (798 lines) [tracked]
- Purpose: post-processing profile (PaniniProjection, Tonemapping, DepthOfField, Bloom threshold 0.9 / intensity 0, …); consumed by the scene's PostProcessingVolume and asserted by the smoke gate.
### unity-srd-viewer/Assets/URP/Materials/Starfield.mat (71 lines) [tracked]
- Purpose: white unlit star material (URP Unlit shader guid 650dd952…).
### unity-srd-viewer/Assets/URP/Materials/Earth_Placeholder.mat (139 lines) [tracked]
- Purpose: dark blue-grey URP Lit earth placeholder material.
### unity-srd-viewer/Assets/Resources/BillingMode.json (1 line) [tracked]
- Purpose: Unity IAP billing mode config (`{"androidStore":"GooglePlay"}`) — irrelevant to the SRD viewer, shipped by default.
### unity-srd-viewer/ProjectSettings/Packages/com.unity.ai.assistant/Settings.json (10 lines) [tracked]
- Purpose: AI-assistant editor settings (checkpoint flags all false/empty) — no product relevance.---

## unity-srd-viewer — ProjectSettings (meaningful keys; rest structural)

Unity editor version: `ProjectSettings/ProjectVersion.txt` → `6000.6.5f1 (3ff58d469c8a)` (Unity 6.0.6-era).

### unity-srd-viewer/ProjectSettings/ProjectSettings.asset (709 lines) [tracked]
- Purpose: Player/global settings.
- Meaningful keys read: `companyName: DefaultCompany`, `productName: unity-srd-viewer`, `defaultScreenWidth/Height 1920×1080`, `m_ActiveColorSpace: 0` (GAMMA — not Linear), `runInBackground: 0`, `usePlayerLog: 1`, `resizableWindow: 0`, `fullscreenMode: 1` (fullscreen window?), `useFlipModelSwapchain: 1`, `forceSingleInstance: 0`, `gpuSkinning: 0`, `scriptingBackend: {Standalone: 0}` (= Mono2x), `apiCompatibilityLevel: 6` (.NET Standard 2.1), `activeInputHandler: 2` (Both), `scriptingDefineSymbols: {}` (no defines), `useDeterministicCompilation: 1`, `gcIncremental: 1`.
- Contracts/invariants: Mono backend is required by the Sony plugin; ActiveInputHandler "Both" is what the SRD quickstart requires (and SrdProjectSetup/SrdSceneBuilder can only remind, not set).
- Observations:
  - Color space is GAMMA (`m_ActiveColorSpace: 0`) while the web twin and URP default to Linear — FLIR colours/shader output will differ from the web's colour pipeline. Not asserted anywhere (ProjectSettings.asset:49).
  - `runInBackground: 0` means a standalone player pauses streaming/reconnect when it loses focus — on the display host, the mirrored stream stops updating if the window is not foreground (ProjectSettings.asset:90).

### unity-srd-viewer/ProjectSettings/QualitySettings.asset (347 lines) [tracked]
- Purpose: 6 quality levels, each with `customRenderPipeline` wired to the URP asset guid a74d7de4…, current level 5.
- Contracts/invariants: every level MUST point at the same pipeline or a player build fails with the mixed-pipeline error (wired by SrdSceneBuilder.WritePipelineToAllQualityLevels; committed values already agree).
### unity-srd-viewer/ProjectSettings/GraphicsSettings.asset (82 lines) [tracked]
- Purpose: `m_CustomRenderPipeline` → URP asset; URP global settings map → UniversalRenderPipelineGlobalSettings.asset; always-included shaders list; no preloaded shader collections.
### unity-srd-viewer/ProjectSettings/EditorBuildSettings.asset (8 lines) [tracked]
- Purpose: `m_Scenes: []` — no scenes registered in Build Settings.
- Observations: SrdBuild passes the scene path explicitly so the player build works, but a human opening Build Settings sees no scene and a Hub "Build and Run" would build nothing; also the smoke/play gates open the scene by path, never via build settings (EditorBuildSettings.asset:6).

### unity-srd-viewer/ProjectSettings/InputManager.asset (440 lines) [tracked]
- Purpose: legacy Input axes; meaningful entries: `Horizontal` (left/right, a/d), `Vertical` (down/up, s/w) — used by SrdDesktopCameraController and SrdInspectionController; `Mouse ScrollWheel` presumed present later in the file.
- Contracts/invariants: the viewer's arrow-key/axis reads depend on these definitions existing (activeInputHandler=Both keeps the old manager active).
### unity-srd-viewer/ProjectSettings/TagManager.asset (46 lines) [tracked]
- Purpose: no custom tags; default 32 layers; `MainCamera` tag comes from Unity built-ins (scene sets `m_TagString: MainCamera`).
### unity-srd-viewer/ProjectSettings/TimeManager.asset (14 lines) [tracked]
- Purpose: fixed timestep 1/50 s (count 2,822,399 / 141,120,000 ≈ 0.02), max allowed timestep 0.333 s, timescale 1, max particle timestep 0.03.
### unity-srd-viewer/ProjectSettings/AudioManager.asset (23 lines) [tracked]
- Purpose: global audio — volumes 1, DSP buffer 1024, virtual voices 512 / real 32, output 48 kHz, spatializer none.
- Observations: `m_DisableAudio: 0`; SrdAudioManager's OnAudioFilterRead needs a live AudioSource — in `-batchmode -nographics` the play gate tolerates this (no assertion on audio).
### unity-srd-viewer/ProjectSettings/URPProjectSettings.asset (16 lines) [tracked]
- Purpose: URP project settings (`UniversalProjectSettings`), last material version 10, default-resources folder.
### unity-srd-viewer/ProjectSettings/EditorSettings.asset (53 lines) [tracked]
- Purpose: serialization mode 2 (ForceText — why scene/prefab YAML is diffable), line endings 2 (Unix?), asset pipeline mode 1, async shader compilation 1, EnterPlayModeOptions enabled with 0 (domain reload ON), cache server off.
- Observations: `m_EnterPlayModeOptionsEnabled: 1` with options 0 = default domain reload — consistent with tests relying on static state resets.
### unity-srd-viewer/ProjectSettings/DynamicsManager.asset (46 lines) [tracked]
- Purpose: default 3-D physics (gravity −9.81, bounce threshold 2, sleep threshold 0.005). No physics use in the viewer (colliders stripped at runtime).
### unity-srd-viewer/ProjectSettings/Physics2DSettings.asset (57 lines) [tracked]
- Purpose: default 2-D physics (gravity −9.81, contact offset 0.01, queriesHitTriggers 1). No 2-D physics in the viewer.
### unity-srd-viewer/ProjectSettings/ClusterInputManager.asset (6 lines) [tracked]
- Purpose: stock Unity cluster-input settings — empty/default; no viewer relevance.
### unity-srd-viewer/ProjectSettings/PhysicsCoreProjectSettings2D.asset (6 lines) [tracked]
- Purpose: stock 2-D physics-core settings — default; no viewer relevance.
### unity-srd-viewer/ProjectSettings/MultiplayerManager.asset (7 lines) [tracked]
- Purpose: stock multiplayer defaults (disabled) — no viewer relevance.
### unity-srd-viewer/ProjectSettings/PresetManager.asset (7 lines) [tracked]
- Purpose: stock preset manager — empty default list.
### unity-srd-viewer/ProjectSettings/VersionControlSettings.asset (7 lines) [tracked]
- Purpose: stock version-control mode settings — no viewer relevance.
### unity-srd-viewer/ProjectSettings/ShaderGraphSettings.asset (19 lines) [tracked]
- Purpose: Shader Graph project settings — stock defaults; no custom shader graphs in the viewer.
### unity-srd-viewer/ProjectSettings/VFXManager.asset (21 lines) [tracked]
- Purpose: Visual Effect Graph settings — stock; the viewer's particle systems are built-in ParticleSystem, not VFX Graph.
### unity-srd-viewer/ProjectSettings/NavMeshAreas.asset (93 lines) [tracked]
- Purpose: NavMesh area names/costs — stock Unity defaults; no navigation in the viewer.
### unity-srd-viewer/ProjectSettings/MemorySettings.asset (36 lines) [tracked]
- Purpose: memory settings (stock defaults). Contextually relevant: the project is documented as memory-critical (SrdEarthAtmosphere's texture-resolution fix cites it) but this asset carries no project-specific override.
### unity-srd-viewer/ProjectSettings/UnityConnectSettings.asset (42 lines) [tracked]
- Purpose: Unity Connect/services settings — stock (offline/disabled) defaults.
### unity-srd-viewer/ProjectSettings/PackageManagerSettings.asset (44 lines) [tracked]
- Purpose: package-manager scoped-registry settings — stock defaults plus the URP/editor scopes.
### unity-srd-viewer/ProjectSettings/ProjectAuditorSettings.asset (36 lines) [tracked]
- Purpose: Project Auditor rule settings — stock defaults.
### unity-srd-viewer/ProjectSettings/SceneTemplateSettings.json (120 lines) [tracked]
- Purpose: scene-template pin states and dependency-type infos — stock defaults (`templatePinStates`, `dependencyTypeInfos`, `defaultDependencyTypeInfo`, `newSceneOverride`).
### unity-srd-viewer/ProjectSettings/ProjectVersion.txt (2 lines) [tracked]
- Purpose: pins the editor version — `m_EditorVersion: 6000.6.5f1`, `m_EditorVersionWithRevision: 6000.6.5f1 (3ff58d469c8a)`.
- Cross-refs: SETUP.md / QUICKSTART.md / SrdBuild.cs hard-code `D:\Unity\Editor\6000.6.5f1`; a version bump requires updating those paths too.

---

## Findings (ranked)

1. **Smoke gate vs committed scene drift (potential red gate at HEAD).** `SrdSceneSmokeGate` requires a secondary FillLight, max directional intensity ≥ 3.0 and Bloom intensity ≥ 0.7; the committed `Main.unity` contains ONE directional light at intensity 1.2 and `DefaultVolumeProfile.asset` has Bloom intensity 0 with threshold 0.9. Either the gate is red at HEAD or the scene/profile were changed after the gate last passed. (SrdSceneSmokeGate.cs:108-139; Main.unity:3012-3029; DefaultVolumeProfile.asset:118-130)

2. **SrdSceneBuilder never builds the satellite it documents.** `SATELLITE_REQUIRED_NODE_NAMES` is declared "used by VerifyScene" but referenced nowhere, `VerifyScene` checks no satellite/node wiring, and `CreateSatelliteRig` (cited by SETUP.md and SrdSatelliteWiringTests as the producer of the committed rig) does not exist in the file. Satellite wiring exists only via SatelliteRigAdder. (SrdSceneBuilder.cs:52-76, 531-563; SrdSatelliteWiringTests.cs:6)

3. **URP-17 transparency recipe applied inconsistently — several "translucent" holographic surfaces render opaque.** `SrdUrpMaterialUtility.MakeTransparent` documents that `_Surface=1` alone is a no-op under URP 17 and that `_ALPHABLEND_ON` does not exist; yet `SrdViewerBootstrap.MakeTransparentUnlit` (orbit ring) and the gauge/SAA/cone/plume materials use exactly the old recipe, and `SrdUrpMaterialUtility` itself is called by no runtime script. The ring (alpha 0.35) and gauge backdrops will render solid. No test covers material surface type. (SrdViewerBootstrap.cs:200-227; SrdFlightGauges.cs:80-83; SrdUrpMaterialUtility.cs:1-22)

4. **Ground-station contact can never fire in the committed scene.** `SrdGroundTrackCones` places stations on `Earth_PLACEHOLDER` (radius 40 m at y=−40) but detects contact by display-space distance from the dish to a station < 0.45 m. Stations sit ~40 m from origin; the satellite rig sits at ~0.1 m. `IsInContact` is therefore permanently false, and `coneHalfAngleDeg` is never used (no cones exist — only beams). (SrdGroundTrackCones.cs:30-33, 85-100, 148)

5. **SrdConnection.FormatServerErr drops `details`-only error payloads.** The gateway's host_state validation path emits `{code, details}` with no message (per the test file's own comment); FormatServerErr returns the generic "server error" for it, so an operator cannot tell a zod validation failure from any other error. The test suite pins the generic default rather than the missing branch. (SrdConnection.cs:466-483; SrdConnectionErrorFormatTests.cs:63-69)

6. **Committed scene references the EULA-gated Sony prefab; fresh checkouts open with a missing prefab instance.** Main.unity embeds a prefab instance of `Assets/SRDisplayUnityPlugin/Runtime/Prefabs/SRDisplayManager.prefab`, a path deliberately gitignored (`.gitignore:25`). Any checkout without the per-machine .unitypackage import has a broken subtree, and `SrdProjectSettingsTests` (which reads that same tree) fails outright. (Main.unity prefab instance 871160685; unity-srd-viewer/.gitignore:23-25; SrdProjectSettingsTests.cs:38-46)

7. **EditMode suite's "no plugin needed" claim is false.** Assets/Tests/README.md says the suite needs "no display, no network, no scene", but `SrdProjectSettingsTests.SettingsAsset_ExistsOnDisk` asserts a file inside the gitignored Sony plugin tree and will fail on a clean checkout — machine-dependent gate. (Assets/Tests/README.md:33-41 vs SrdProjectSettingsTests.cs:38-46)

8. **SrdBuild failure exits 0.** A failed `BuildPipeline.BuildPlayer` logs an error but never calls `EditorApplication.Exit(1)`; under `-batchmode -quit` the process exits 0, so any CI wrapper keying on exit code would accept a broken player build. (SrdBuild.cs:40-55)

9. **Player runs Gamma colour space and background-pauses.** `m_ActiveColorSpace: 0` diverges from Linear (web twin/URP default), and `runInBackground: 0` freezes the mirrored stream when the player window loses focus — a display-host failure mode with no diagnostic. (ProjectSettings.asset:49, 90)

10. **Hotkey F1 double-handled; W collides with orbit.** `SrdVolumetricOnboarding.Update` and `SrdDesktopOverlay.Update` both read F1, so one press toggles two help surfaces. `SrdInspectionController` binds W to space weather AND uses W (with A/S/D/arrows) for orbit — pressing W both orbits and toggles the weather overlay. Key ownership covers M/P/Y/K/Space only. (SrdVolumetricOnboarding.cs:163-170; SrdDesktopOverlay.cs:64-70; SrdInspectionController.cs:148-151, 252-255)

11. **Web-vs-Unity doc/comment drift in the GlbImport README and SceneBuilder README.** The GlbImport README says to add registry `"com.unity.gltfast": "7.5.0"` while the committed manifest uses the git fork `com.atteneder.gltfast#openupm`; the SceneBuilder README lists `renderers.Add` and `PlayerSettings.activeInputHandler` as CONFIRMED APIs that the shipped code does not (and cannot) use. (GlbImport/README.md:59-67 vs Packages/manifest.json:10; SceneBuilder/README.md:108-128 vs SrdSceneBuilder.cs:198-226, 305-314)

12. **srd-protocol.yml Node version claim is stale.** The workflow header says `node-version: 20` "matches ci.yml EXACTLY" and sets Node 20, but ci.yml uses Node 22 in every job. Either the SRD gate runs on an older Node than the tools are tested under, or the comment is wrong — a silent toolchain split. (srd-protocol.yml:113-115,190 vs ci.yml:37,117,463,515,754)

13. **check_vault_links.py is not wired into any gate.** Its docstring calls it "usable as a CI gate", but no workflow invokes it; broken vault links ship green. (tools/check_vault_links.py:14-16; ci.yml has no reference)

14. **tools/vacuityProbe.mjs cannot fail.** *(Resolved 2026-12-10: the probe is now repo-relative and dynamic — it scans every `*.test.ts(x)` in BOTH trees (`src/web/tests/unit` and the `src/`-colocated suites, `TREES`/`collectTestFiles` in tools/vacuityProbe.mjs:88-105) instead of the frozen 30-file list, exits 1 on an unasserted named spy or vacuous body (2 if an audited directory is missing), and is enforced by `npm run test:vacuity` plus `src/web/tests/unit/vacuityProbe.test.ts` under the standard suite/CI. Class B′ counter/capture assertions, the environment-stub rule (console/Math.random/Date clock pins counted as `[env-stub]`), and `it.each` body scanning were added at widening; the former hardcoded `src/web/tests/unit/__vacuityProbe.mjs` copy has been deleted.)* Original finding: it printed NO-ASSERT counts and vacuous blocks but always exited 0 and audited a frozen list of 30 test files; new test files were uninspected. (tools/vacuityProbe.mjs:11-24,53,68)

15. **hf_push_public.sh dry-run preview uses a different exclusion engine than the upload.** The preview greps tracked files with its own regexes while the real upload passes the `EXCLUDES` array; the two lists can drift and the preview would misreport what ships. (tools/hf_push_public.sh:98-103 vs 43-61)

16. **generate_health/server.ts line-count coupling.** `repo.serverTsLines` re-counts `src/server/src/server.ts` on every freshness check; any concurrent edit to that file on another branch makes `health.json --check` fail until regenerated — a cross-agent merge-conflict magnet (by design, but sharp). (tools/generate_health.cjs:267-270; ci.yml:480-481)

---## Gate inventory

Every gate implied by `.github/workflows/**`, `deploy/**`, `Dockerfile`, `docker-compose.yml`, and the tools they run. Format: gate — command — exit-code handling / failure mode.

### ci.yml — job `server` (ubuntu, Node 22, timeout 15 min, working-directory src/server)
1. `tsc --noEmit` typecheck — step fails on any error.
2. Unit + coverage single pass — `node ../../tools/ensure_health_dir.cjs && npx vitest run --no-file-parallelism --coverage --reporter=default --reporter=json --outputFile.json=../../outputs/health/server-vitest.json` — vitest exits non-zero when tests fail OR when coverage floors in vitest.config.ts are breached; artifact `health-server` uploaded `if: always()` with `if-no-files-found: warn`.
3. `npm run build` (tsc) — step fails on type error.
4. Dist-parity — bash greps on `dist/server/src/server.js`:
   - `safeSecretEqual(registrationSecret, TOKEN_REGISTRATION_SECRET)` must be present → else `::error::` + exit 1.
   - `Privileged role issuance disabled` must be present → else `::error::` + exit 1.
   Failure mode: a refactor that keeps behaviour but renames the string reddens the gate (deliberate: executable check must survive into dist).

### ci.yml — job `web` (ubuntu, Node 22, timeout 15 min, working-directory src/web)
5. `npx tsc -b` project-reference typecheck.
6. `npx tsc --noEmit -p tsconfig.tests.json` test-code typecheck (D-12).
7. `npm run lint` (oxlint) — warnings advisory, errors fail.
8. `npm run test:json` — vitest suite + JSON reporter.
9. `npm run test:coverage` — coverage thresholds in vite.config.ts:256-262 (global lines 68 / branches 58; per-directory sim/ 80/68, state/ 84/73, services/ 80/65) — non-zero on breach. (The stale generate_health.cjs comment citing lines 70/60 at vite.config.ts:118 is superseded.)
10. `cp -f coverage/coverage-summary.json ../../outputs/health/web-coverage-summary.json` — fails if the summary was not written.
11. Campaign parity — `cmp -s ../campaigns/pslv-c59.json src/data/pslv-c59.json` → `::error::` + exit 1 on mismatch (backup gate; authoritative compare is campaignYamlParity.test.ts in the vitest step).
12. `npm run build` (tsc -b + vite).
13. `node ../../tools/generate_health.cjs --dist-only` — writes `outputs/health/web-dist.json`; dies (exit 1) when dist/assets has no index-*.js.
14. Preload-set gate — inline `node -e` BFS over `dist/index.html`-resolved entry:
    - missing entry chunk → exit 1;
    - dangling import → exit 1 (checked on discovery);
    - RAW_BUDGET 850,000 B / GZIP_BUDGET 280,000 B exceeded → exit 1 with per-chunk report;
    - any heavy-vendor name in the static closure or modulepreload set (three-vendor-, LineChart-, ReferenceLine-, html2canvas-, index.es-, ort.bundle, .wasm) → exit 1;
    - W59 fail-closed guard: `set +e`, capture RC, print output, `case "$OUT" in *"Byte budget OK:"*)` — a missing verdict line → exit 1 (broken quoting cannot be silently inert).
15. Bundle budget — every `dist/assets/index-*.js` ≤ 700×1024 B; no file found → exit 1; over → exit 1.
16. Asset budget — `public/models/*.glb` largest ≤ 300×1024 B; `*.onnx` largest ≤ 800×1024 B; no file of a pattern → exit 1 (the asset must exist).
17. Artifact upload `health-web` (`outputs/health/web-*.json`, `if: always()`, warn if absent).

### ci.yml — job `health-report` (ubuntu, Node 22 + Python 3.12, timeout 10 min, needs [server, web])
18. `node tools/generate_health.cjs --check` — freshness gate: downloads both artifacts, recomputes schema-3 health.json, diffs field-wise ignoring ts/gitCommit/e2e.lastLocalRun*/generatedBy/policy/*.source; ANY diff → field list + exit 1. Also fails when NO coverage evidence exists (K7-14). A failure in `needs` skips this whole job.
19. `python tools/validate_issue_catalog.py` — exit 1 on structural inventory errors (duplicates, orphans, missing active IDs, RETIRED section count, retired-registry mismatch, orphan-copy guard).
20. `python tools/validate_issue_catalog.py --self-test` — exit 1 if the fact-checker misjudges any planted case (line fixtures + wiring docs + budget unit test).
21. `python tools/validate_issue_catalog.py --facts` — every countable claim in LIVE_DOCS must match health.json, be policy-context, or carry the one health:history marker; exit 1 otherwise.

### ci.yml — job `web-e2e` (ubuntu, Node 22, timeout 25 min)
22. `npm run e2e:ci` with `PERF_ALLOW_DEGRADED_SKIP=1` — Playwright chromium; a failing spec fails the step (the frame-budget spec may skip its strict 200 ms p95 under the env flag, but the 1000 ms ceiling stays asserted).

### ci.yml — job `docker-smoke` (ubuntu, timeout 20 min)
23. `docker build --target server -t orbitdeck-server:smoke .` — build failure fails.
24. `docker build --target web -t orbitdeck-web:smoke .` — build failure fails (includes nginx cert generation).
25. Boot smoke — run container with `NODE_ENV=production`, `JWT_SECRET=ci-docker-smoke-not-a-real-secret`; poll `docker exec srv wget -q -O /dev/null http://127.0.0.1:4000/api/health` 15×2 s; no 200 → `docker logs` + `::error::` + exit 1.

### ci.yml — job `ml-parity` (ubuntu, Python 3.12, timeout 15 min)
26. `python tools/sync_onnx_to_public.py --check` — exit 1 on missing deployed ONNX, size/sha mismatch vs src/models/ml/onnx, or metadata digest mismatch. READ-ONLY.
27. `python src/models/ml/train_on_real_data.py --subsystem ADCS --no-eval | tee ml_parity.log` with `set -o pipefail`; then `grep -q "SKIP ADCS"` — missing skip line → `::error::` + exit 1; script non-zero fails via pipefail.

### ci.yml — job `verify-compiled-twin` (ubuntu, timeout 15 min, working-directory src/models/twin)
28. `cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DORBITDECK_REQUIRE_TS_CPP_PARITY=OFF` — configure failure fails.
29. `cmake --build build --config Release -j2` — build failure fails.
30. `./build/verify_twin` — gates G1–G5; with the descope define it reports the descope and exits 0; G6 is NOT enforced.
31. `ctest --test-dir build --output-on-failure -LE parity` — determinism tests; parity label excluded.
32. Honesty step — if `parity_golden.txt` exists, prints `::notice::` (does not fail); if `parity_golden_ts.txt` exists, `grep -E '^#[[:space:]]*tsHash[[:space:]]*='` must match or the step fails (prevents vacuous honesty).

### ci.yml — job `archival-and-provenance` (ubuntu, Node 22 + Python 3.12, timeout 15 min)
33. `npx tsx ../scenarios/validate_archival_packs.ts` — archival pack validation; failure fails.
34. `node tools/srd-protocol-check/harness.mjs --mock-host --timeout=60` — exit 0 iff the fixed client parses ≥5 mirror_state frames against the in-process fake host; watchdog exit 124 on hang.
35. `node tools/srd-protocol-check/harness.mjs --help` — exit 0 smoke of the flag surface.
36. `python tools/build_processed.py --check` — `continue-on-error: true` (datasets absent on CI).
37. `python tools/verify_ml_corpus.py` — `continue-on-error: true`.
38. `python tools/check_dataset_provenance.py` — `continue-on-error: true`.

### srd-protocol.yml — job `protocol` (ubuntu, Node 20, timeout 15 min)
39. Syntax check — `node --check` each `tools/srd-protocol-check/*.mjs` and `tools/srd-mock-host/*.mjs`; zero files found → `::error::` + exit 1. Runs BEFORE npm ci for a fast failure.
40. `npm ci` in src/server (ws, tsx, socket.io) and src/web (socket.io-client) — install failure fails.
41. Prepare synthetic `.env` + balance JWT keypair — `set -euo pipefail`; refuses to overwrite an existing `src/server/.env` (exit 1); defensively removes any orphan `jwt_public.pem` if somehow present (a fresh checkout is already balanced-absent — neither half is committed); writes a `.env` from the job env.
42. `node tools/srd-protocol-check/harness.mjs` (10-min step timeout) — full real-server run: exit 0 iff GREEN (fixed client connected, parsed ≥10 mirrors, open at T), B1 (legacy closed by T), B2 (legacy raw frames > 0, parsed == 0).
43. `node tools/srd-mock-host/self-test.mjs` (10-min step timeout) — exit 0 on PASS (≥90 mirror events @ 8.5–11.5 Hz, alarm active→cleared, field checklist, monotonic mission time), 1 on FAIL; server child killed on every path.
44. Restore — `if: always()`: remove synthetic `.env`, `git checkout -- src/server/keys/jwt_public.pem` (tolerated no-op — the key is gitignored and absent from HEAD, so there is nothing tracked to restore); best effort, never masks the tool verdict (no `set -e`).

### deploy / Dockerfile / compose implied gates
45. nginx config validity — implied by `docker build --target web` (nginx -t is not run explicitly; a broken conf.d file fails only at container start). `docker-smoke` does not start the web container.
46. nginx :443 requires `/etc/nginx/certs/fullchain.pem` + `privkey.pem` at config-load time — the Dockerfile generates a 10-year self-signed cert at build so the listener always starts; a deployment must mount a real chain over `/etc/nginx/certs`.
47. Server container healthcheck — `wget -q -O /dev/null http://127.0.0.1:${PORT}/api/health` every 30 s, timeout 5 s, start_period 15 s, retries 5; `web` service `depends_on: server: service_healthy` (compose A14/L10). Health is LIVENESS-only — 200 as soon as the listener is up.
48. Server fail-closed boot — production aborts unless `JWT_SECRET` (HS256) or `JWT_PRIVATE_KEY`+`JWT_PUBLIC_KEY` (RS256) is provided; compose refuses to start without `TOKEN_REGISTRATION_SECRET` (`:?` in the interpolation).
49. CSP parity — `src/web/tests/unit/nginxCspParity.test.ts` (runs inside the web vitest gate) compares nginx CSP directives with server `CSP_DIRECTIVES`.

### tools-only gates not wired into CI (manual)
50. `python tools/check_vault_links.py` — exit 1 on broken vault links; not invoked by any workflow.
51. `node tools/vacuityProbe.mjs` — **enforced gate** (wired 2026-12-10): exit 1 on unasserted named spies/vacuous bodies, 2 if an audited directory is missing; run directly via `npm run test:vacuity` and shelled by `src/web/tests/unit/vacuityProbe.test.ts` under the standard suite/CI. Scope is BOTH trees (`tests/unit` + `src/`-colocated, `TREES`/`collectTestFiles`, tools/vacuityProbe.mjs:88-105), widened 2026-12-10 with the B′/env-stub/`it.each` precision rules; the wrapper pins the scope string so a silent narrowing back to tests/unit fails.
52. `bash tools/hf_push_public.sh` — exit 2 bad args, 3 tracked secret/unlicensed path, 4 not authenticated, 5 not confirmed; requires `--yes-confirmed`.
53. `python tools/fetch_datasets.py --check` — exit 1 on any missing/mismatched canonical dataset; no workflow invokes it.
54. `python tools/generate_health.cjs --write` — only run outside CI; die() = exit 1 on missing artifacts.

### unity-srd-viewer gates (batchmode, self-hosted Windows, NOT in hosted CI)
55. EditMode suite — `Unity.exe -batchmode -quit -runTests -testPlatform EditMode -projectPath D:\OrbitDeck\unity-srd-viewer`; green = exit 0 + "Test Run Success"; committed artefacts record 140/140 (2026-10-20) and 136/136 (2026-11-04).
56. `SrdSceneSmokeGate.Run` via `-executeMethod` — `EditorApplication.Exit(1)` in batchmode on any failed check; in-editor failures only log.
57. `SrdDesktopPlayGate.Run` via `-executeMethod` — play-mode gate; always `EditorApplication.Exit(0/1)` after evaluation; watchdog fail path exits 1.
58. `SatelliteRigAdder.EnsureSatelliteInSceneBatch` — exits 1 only when the scene cannot be opened; missing/unverified SatelliteAssetRef logs an error and returns WITHOUT modifying (no non-zero exit).
59. `SrdBuild.Build` via `-executeMethod` — logs BUILD FAILED but does NOT exit non-zero; a CI consumer must grep the log, not trust the exit code.
60. GlbImport menu — editor-only; missing REQUIRED node logs errors and does not write the ref; no exit-code contract (it is a menu, not a batch entry point).
61. `node unity-srd-viewer/Assets/Editor/GlbImport/dump-manifest.mjs` — exit 1 on copy corruption or missing REQUIRED nodes; the Unity-side manifest drift detector.
62. `run-srd-display.ps1` — not a gate (launcher); probes `$Server/health` (not `/api/health`).

### Atlas coverage check
- Enumerated: **157** non-meta files (`git ls-files` over the scope paths; `git ls-files -o --exclude-standard` is empty in scope; 3 files differ from HEAD in the working tree and are the same 3 entries marked [modified]). Recount 2026-12-10 reproduces 157 exactly (2 workflows + 1 deploy + 23 tools + 124 unity-srd-viewer non-meta + 7 root configs); the `###` heading count (170) is higher because it includes gate-inventory subheads, not because files were added. Meta files (`*.meta`) were reviewed structurally only (GUID → asset resolutions for Main.unity and the prefab are recorded above) and are not individually listed.
- Atlas entries written: all 157 appear exactly once above, grouped by directory. Large YAML assets (`Main.unity` ~3.5k lines, `Satellite.prefab` 39,591 lines) and binary `satellite.glb` are covered by structured summaries as instructed.
- Count check: 157 enumerated == 157 atlas entries (individual or documented structural summary).