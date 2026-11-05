# Hugging Face push — safety audit & recommendation

**Date:** 2026-11-05
**Question asked:** "push everything to Hugging Face, check nothing is sensitive / leaking"
**Short answer:** Do **not** push everything. Two things block a verbatim push, and — separately — the
sensitive material is *already public on GitHub*, which is the bigger problem here.

---

## 1. The headline: the GitHub repo is already public

`https://github.com/dev25bansal-ops/OrbitDeck` reports `visibility: PUBLIC` and serves
`master` live. Verified directly against the public raw endpoint:

| Path | Public HTTP status |
|---|---|
| `OrbitDeckVault/30 Competitors/Slingshot Watch.md` | **200 (served)** |
| `OrbitDeckVault/20 Concept Note/Concept Note v1 Extracts.md` | **200 (served)** |
| `README.md` | 200 |
| `docs/pricing.md` | 404 (never pushed) |
| `src/server/keys/jwt_private.pem` | 404 (not exposed) |
| `research/ENGINEERING-ASSESSMENT-2026-10-17.md` | 404 (never pushed) |
| `research/GLOBAL_LANDSCAPE_REPORT.md` | **200 (served — tracked)** |
| `research/claim_verdicts.json` | **200 (served — tracked)** |

So the full internal strategy vault — **pricing (Starter ₹20L/sat/yr · Pro ₹35L/sat/yr · Enterprise
₹1–2 cr), ~83% gross-margin claim, CAC/LTV, ARR roadmap (₹1–2 cr → ₹5–8 cr → ₹20–40 cr), named
anchor-LOI targets (Pixxel, GalaxEye), and the Slingshot competitor playbook** — has been readable
by anyone since the vault was committed on **2026-10-03**. That is **72 of the 83 vault files** in
the pushed `master` (the other 11 are newer, local-only), plus 14 `research/` files including
`GLOBAL_LANDSCAPE_REPORT.md` and `claim_verdicts.json` (both confirmed served).

**Pushing to Hugging Face will not newly leak that content — it is already leaked.** If the intent
was confidentiality, the fix is on GitHub (make it private and/or scrub history), not HF.

---

## 2. If the goal is a *clean supplemental* HF push, these block it

### 2a. Secret key material (would leak only via a naive folder upload)
| Item | Status | Note |
|---|---|---|
| `src/server/keys/jwt_private.pem` | on disk, gitignored, **not** on GitHub | **Real, valid 2048-bit RSA key** (`openssl rsa -check` → `RSA key ok`) — the RS256 **token-signing** key; `src/server/src/auth.ts:90-116` auto-loads it. |
| `src/server/.env` | on disk, gitignored | Contains a real 50-char high-entropy `JWT_SECRET` + a 20-char `TOKEN_REGISTRATION_SECRET`. |
| `.claude/worktrees/agent-aabbeb8ad23b601b8/src/server/keys/jwt_private.pem` | on disk | A second copy of the same key. |

**Why this matters for HF specifically:** `huggingface_hub.HfApi.upload_folder()` does **not**
honour `.gitignore` — verified in the installed v1.18.0 source: *"the `.gitignore` file is not taken
into account"*. So `hf upload <repo> .` from the repo root **would** publish the RSA key and the
`.env`, even though git never would. Git's ignore rules give zero protection on the HF path.

### 2b. Dataset licensing — the hardest constraint
`datasets/` is **36 GB on disk** (gitignored, so never on GitHub). Composition:

| Corpus | Size | Licence | Redistributable on a public HF dataset? |
|---|---|---|---|
| `esa_adb/` (ESA-ADB) | **36.4 GB** (1184 files, 1045 zips + 26 GB CSV) | **NONE DECLARED** | **NO — hard blocker.** Repo's own `datasets/provenance.yaml:29` and `LICENSE_NOTE.md`: *"no licence declared … do not describe as open data"*. No `LICENSE` file exists anywhere in the tree. No permission to redistribute was ever granted. |
| `opssat_ad_full/` + `opssat_segments.csv` | 19 MB (+19 MB dup) | CC BY 4.0 (Zenodo DOI 10.5281/zenodo.15108715) | Yes, with attribution. (Local `LICENSE` says MIT — a noted discrepancy; attribute per CC BY 4.0.) |
| `telemanom_full/` + `telemanom_parquet/` + labelled CSV | ~344 MB | Apache-2.0 / public research (Caltech-JPL) | Yes, with attribution (Hundman et al., KDD 2018). |

Uploading the working tree to HF would publish `esa_adb/` — an unlicensed 36 GB redistribution.

### 2c. Repo's own docs misstate the ESA-ADB licence
The repo contradicts itself and the **public** copy carries the wrong claim:
- `README.md:340` and `LICENSE:31` and `docs/open-source-licenses.md:69` all say **"ESA-ADB — CC BY 3.0 IGO"**.
- `datasets/LICENSE_NOTE.md:15` says that exact claim **"is wrong"** and supersedes it with "no licence declared".

Publishing a CC BY claim the data owners never granted is itself the liability.

### 2d. Untracked-but-not-ignored scratch (would be swept in by `git add -A` / folder upload)
`git add -A` dry-run stages **6,419 files**, including **5,002** under `.mimosa/` (a 52 MB tool
snapshot cache — checked clean of secrets, but pure noise *and* a third-party-redistribution
concern: its snapshots include third-party source such as Unity packages, so publishing it would
redistribute code you don't own). Plus:
- `docs/pricing.md` — full commercial packaging & pricing model (untracked, never on GitHub)
- `docs/audits/*.md` — **15 internal security audit docs** with Critical/P0 exploit reproductions
- `research/ENGINEERING-ASSESSMENT-2026-10-17.md` + `research/FLEET_REPORTS_2026-10-17/` — pre-fix vulnerability inventory
- `tools/fetch_datasets.py`, `build-test/` (CMake/MSVC tree), `.research/*`, `.audit-120/*`, `.adoption-drafts/*`, `tmp-*`, `*.log`

### 2e. Strategy docs are compiled into the shipped app bundle
Independent of git: `src/web/src/data/vault-snapshot/` holds 5 vault docs, tracked, and
`VaultViewerModal.tsx:27-31` imports them with `?raw`. The built output proves it —
`src/web/dist/assets/` contains **`Slingshot Watch-O1ixqjyW.js`** and **`Corrected Claims v2-B_r1TkQ6.js`**.
The vault is registered in the app's nav (`modalRegistry.tsx:345`, `NAV_GROUP_B`) as a visible
**"Vault"** button, so **any user of the deployed app can read the competitor playbook and the
claim-refutation register** — no git access required. A non-git HF deploy would still expose it.

### 2f. Hygiene / mechanical
- No HF credentials on this machine (`hf auth whoami` → *Not logged in*; `Has saved token ?: False`).
- `git fsck` reports **0 missing blobs / 0 errors** (1,167 dangling objects, which are harmless leftovers). The repo is healthy. Note the tracked `outputs/git-integrity-check.txt` (dated 2026-09-17) recorded 268 missing blobs *at that time* — resolved since; it is a stale artifact, not a current condition.
- Earth textures (`src/web/public/textures/earth/*`, 2.5 MB, tracked) have **no attribution file** — a licence gap.
- `src/models/ml/__pycache__/*.pyc` (2 files) are tracked despite the `__pycache__/` ignore rule.
- Committer personal emails (`dev25bansal@gmail.com`, `orayan1267@gmail.com`) are public in history — expected for a personal project, but note it.

---

## 3. What is *not* a leak (checked and cleared)

- **No API keys/tokens in any tracked file or anywhere in git history** — zero matches for `hf_`,
  `ghp_`, `github_pat_`, `sk-ant-`, `AKIA`, `xox[baprs]-` prefixes, and **no real private key ever
  committed** (the only "PRIVATE KEY" strings in history are the commented *placeholder* in
  `src/server/.env.example` and a Node compile-cache binary).
- The `.mimosa/` 5,000-file snapshot cache contains **no secrets and no private keys**.
- `src/shared/commercial.ts` pricing is public-by-design (it renders the pricing page) — correctly not a leak.
- The dev-secret fallback in `auth.ts:138` is clearly labelled and hard-exits under `NODE_ENV=production`.
- Sony SRDisplay plugin is BSD-3-Clause (redistributable); `glTFast` is MIT.
- No personal PII (student/instructor names, personal addresses) in tracked content.

---

## 4. Recommended path

**Step 0 — decide the real question.** If the business material must stay private, the action is on
**GitHub** (make the repo private; optionally purge the vault from history), not HF. HF would just be
a second copy of it.

**Step 1 — hygiene (do regardless):**
1. Rotate the RS256 key pair and the `.env` secrets (`bash src/server/keys/rotate-keys.sh`), invalidating the on-disk material.
2. Fix the ESA-ADB licence claim in `README.md:340`, `LICENSE:31`, `docs/open-source-licenses.md:69` → "no licence declared".
3. `git rm --cached` the two `.pyc` files; add attribution for the earth textures or replace them.

**Step 1b — if the GitHub repo must not publish the strategy vault:**
Making the repo private stops *future* exposure but leaves the vault in history (anyone who cloned or
forked keeps it, and GitHub's public cache). Removing it properly needs a history rewrite, e.g.
`git filter-repo --path OrbitDeckVault --path research --invert-paths`, then force-push — and then
rotate anything that was ever public.

**Step 2 — publish a deliberate subset (not "everything"):**
- **Code →** an HF **Space** or **model** repo containing the app source, excluding secrets/strategy/scratch.
- **Datasets →** a separate HF **dataset** repo with the **redistributable corpora only**
  (OPSSAT-AD CC BY 4.0 + NASA Telemanom), each with a dataset card + attribution.
  **Exclude `esa_adb/` entirely.**

Use `tools/hf_push_public.sh --repo <user>/<name> --type model --dry-run` (shipped with this audit).
It encodes the hard excludes (keys, `.env`, `datasets/`, `.mimosa/`, `node_modules/`, scratch) as
`--exclude` args, refuses if a secret is git-tracked, and refuses to upload without `--yes-confirmed`.
`.hfignore` documents the same contract for humans.

> Verify after any upload: the HF **Files** tab must show no `keys/`, no `.env`, no `datasets/`, no `.mimosa/`.

---

## 5. Audit provenance

Full-file secret/sensitive sweep run over the push set (1,007 tracked + 5,412 untracked-not-ignored
+ 16,457 historical paths) using 12 parallel scanners (live secrets, git-history secrets, key
material, PII, cloud infra, internal agent artifacts, business strategy, HF model licences, dataset
licences, large-file push-breakers, worktree/git metadata, docs) with independent adversarial
verification of every candidate finding. **108 findings adjudicated: 31 confirmed, 77 refuted**
(of the confirmed: 1 critical, 3 high, 6 medium, 21 low). Independent deterministic checks (grep for
credential prefixes across all tracked files and all history blobs, `openssl rsa -check`, HF source
inspection, public-GitHub HTTP probes, `git fsck`) were run directly and are cited inline above.

Remaining scope limits, stated honestly: the sweep covers text in the repo; binary blobs under
`datasets/` were assessed by filename/manifest only (their bytes were not parsed). Eleven low-severity
verifiers (large-file, cloud-infra, worktree scans) had not returned when the sweep was stopped —
each of those three dimensions was checked directly in this session (no tracked file exceeds 5 MB;
no cloud credentials found; the agent worktrees are git-excluded via `.git/info/exclude`), so nothing
in that residue is unexamined.

### Files produced by this audit
- `HF_PUSH_AUDIT_2026-11-05.md` — this report
- `.hfignore` — human-readable exclusion contract for any HF upload
- `tools/hf_push_public.sh` — safe push script (excludes secrets/datasets/strategy; refuses if a secret is tracked; requires `--yes-confirmed`)
