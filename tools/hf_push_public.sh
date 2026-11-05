#!/usr/bin/env bash
# OrbitDeck — safe Hugging Face publish
#
# WHY THIS EXISTS
# `huggingface_hub.HfApi.upload_folder()` does NOT honor .gitignore (verified:
# "the .gitignore file is not taken into account"). A bare `hf upload <repo> .`
# from the repo root would therefore publish, among other things:
#   * src/server/keys/jwt_private.pem   — the live RS256 token-signing key
#   * src/server/.env                   — a real 50-char JWT_SECRET
#   * datasets/                         — 36 GB incl. ESA-ADB, which carries
#                                         NO licence (may not be redistributed)
#   * .mimosa/, node_modules/, build output, internal audit docs
#
# This script publishes ONLY the deliberately-public subset and refuses to run
# if any known-secret path is still reachable.
#
# USAGE
#   bash tools/hf_push_public.sh --repo <user>/<name> [--type model|dataset|space] [--dry-run]
#
# Nothing is uploaded without --yes-confirmed (unless --dry-run).

set -euo pipefail

REPO=""
REPO_TYPE="model"
DRY_RUN=0
CONFIRMED=0

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="${2:-}"; shift 2 ;;
    --type) REPO_TYPE="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --yes-confirmed) CONFIRMED=1; shift ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "unknown arg: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$REPO" ]; then echo "ERROR: --repo <user>/<name> is required" >&2; exit 2; fi

# Hard exclusions — must match .hfignore. These are the paths that MUST NOT ship.
EXCLUDES=(
  ".git/*"
  "node_modules/*" "*/node_modules/*"
  "**/keys/*" "src/server/keys/*"
  "**/*.pem" "**/*.pem.new" "**/*.key" "**/*.p12" "**/*.pfx" "**/*.jks"
  "**/.env" "**/.env.*" "!.env.example"
  "datasets/*"
  # Confidential business material — firm strategy, pricing, competitor playbook,
  # and the pre-fix vulnerability inventory. See HF_PUSH_AUDIT_2026-11-05.md.
  "OrbitDeckVault/*" "src/web/src/data/vault-snapshot/*" "docs/audits/*" "research/*"
  "ISSUES_AND_REQUIRED_FIXES.md" "ISSUES_CATALOG_v4_2026-09-17.md" "GRAND_FLEET.md"
  "FLEET_OPS.md" "SESSION_HANDOFF.md" "OrbitDeck_Concept_Note.pdf" "docs/pricing.md"
  ".mimosa/*" ".claude/*" ".research/*" ".audit-120/*" ".adoption-drafts/*"
  ".push-sweep/*"
  "outputs/*" "build-test/*" "_archive/*"
  "tmp-*/*" "tmp-*.txt" ".tmp_*" ".spec.tmp.md" ".linkfiles.txt" ".zcode"
  "unity-srd-viewer/Library/*" "unity-srd-viewer/Builds/*" "unity-srd-viewer/Logs/*" "unity-srd-viewer/obj/*"
  "*.log" "*.tlog" "debug.log"
)

# --- Preconditions: refuse if a known-secret path is present & reachable ------
FAIL=0
for p in "src/server/keys/jwt_private.pem" "src/server/.env" "src/server/jwt_private.pem"; do
  if [ -f "$p" ]; then
    echo "[SAFETY] secret present on disk: $p  (excluded from upload — OK, but rotate it)"
  fi
done
for p in "src/server/keys/jwt_private.pem" "src/server/.env"; do
  if git ls-files --error-unmatch "$p" >/dev/null 2>&1; then
    echo "[SAFETY] FATAL: $p is TRACKED by git — it would be published. Run:" >&2
    echo "         git rm --cached '$p' && git commit -m 'chore: untrack secret'" >&2
    FAIL=1
  fi
done
if git ls-files --error-unmatch "datasets/raw/esa_adb" >/dev/null 2>&1; then
  echo "[SAFETY] FATAL: unlicensed ESA-ADB bytes are git-tracked." >&2
  FAIL=1
fi
[ "$FAIL" -eq 1 ] && { echo "Aborting: a secret/unlicensed path is tracked." >&2; exit 3; }

AUTH=""
if [ "$DRY_RUN" -ne 1 ]; then
  AUTH=$(hf auth whoami 2>/dev/null | head -1 || true)
  if [ -z "$AUTH" ]; then echo "ERROR: not logged in to Hugging Face. Run:  hf auth login" >&2; exit 4; fi
  echo "[hf] authenticated as: $AUTH"
fi

# --- Build the exclude args --------------------------------------------------
EXARGS=()
for e in "${EXCLUDES[@]}"; do EXARGS+=(--exclude "$e"); done

# --- What WOULD ship? (honest preview; never claims more coverage than it has)
echo "[hf] repo=$REPO type=$REPO_TYPE root=$(pwd)"
echo "[hf] excluded: ${#EXCLUDES[@]} patterns (keys, .env, datasets/, strategy docs, .mimosa/, node_modules/, scratch/)"

if [ "$DRY_RUN" -eq 1 ]; then
  echo "[hf] --dry-run: listing tracked files that survive the exclude set"
  git ls-files | grep -vE '^(datasets|_archive|outputs|build-test|\.mimosa|\.claude|\.research|\.audit-120|\.adoption-drafts|\.push-sweep|OrbitDeckVault|research|docs/audits)/' \
    | grep -vE '\.(pem|key|p12|pfx|jks)$|(^|/)\.env$|/keys/|vault-snapshot/' | head -200
  echo "[hf] dry-run complete — nothing uploaded."
  exit 0
fi

if [ "$CONFIRMED" -ne 1 ]; then
  echo "[hf] refusing to upload without --yes-confirmed (this is a PUBLIC-by-default repo)." >&2
  exit 5
fi

# --- Upload ------------------------------------------------------------------
# upload_folder does not read .gitignore or .hfignore; the --exclude args are the
# only thing standing between this repo and the exclusions above.
hf upload "$REPO" . . --repo-type "$REPO_TYPE" "${EXARGS[@]}"

echo "[hf] uploaded. Verify at https://huggingface.co/$REPO_TYPE/$REPO (check the Files tab for leaked paths)."
