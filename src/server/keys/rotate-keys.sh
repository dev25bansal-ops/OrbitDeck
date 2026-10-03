#!/bin/bash
# I4: Monthly JWT rotation.
#
# Mints a fresh RSA signing key under a MONOTONIC kid (orbitdeck-{N+1}, never
# reused and never inverted) and publishes it in jwks.json together with the
# immediately previous kid; the next run prunes the older kid.
#
# There is NO overlapping-acceptance grace period. src/server.ts verifies with
# a single key loaded from jwt_public.pem (getJwtVerifyKey()), never through a
# JWKS lookup, so tokens signed by the previous kid stop validating the moment
# the service restarts on the new key. Run the restart in the same maintenance
# window as the rotation.
set -euo pipefail

KEY_DIR="$(cd "$(dirname "$0")" && pwd)"

# --- kid allocation ---------------------------------------------------------
# Monotonic across runs: NEW is always one above the highest orbitdeck-N already
# published. The previous version hard-coded a two-slot orbitdeck-1 <->
# orbitdeck-2 swap, so a second run re-published orbitdeck-1 with brand-new key
# material — a kid already bound to different material — leaving the published
# JWKS in disagreement with the key the verifier resolves.
NEXT_N="$(
  node -e '
const fs = require("fs");
let kids = [];
try {
  const jwks = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  kids = (Array.isArray(jwks.keys) ? jwks.keys : []).map((k) => String(k && k.kid));
} catch (e) { /* absent or unreadable jwks.json — treat as the first rotation */ }
const nums = kids
  .map((kid) => { const m = /^orbitdeck-(\d+)$/.exec(kid); return m ? parseInt(m[1], 10) : null; })
  .filter((n) => n !== null);
process.stdout.write(String((nums.length ? Math.max(...nums) : 0) + 1));
' "$KEY_DIR/jwks.json"
)"
NEW_KID="orbitdeck-${NEXT_N}"
if [ "$NEXT_N" -gt 1 ]; then OLD_KID="orbitdeck-$((NEXT_N - 1))"; else OLD_KID=""; fi

echo "[rotate-keys] ${OLD_KID:-(no prior kid)} -> $NEW_KID at $(date -u +%Y-%m-%dT%H:%M:%SZ)"

# --- staging ----------------------------------------------------------------
# The PRIVATE key is generated in a 0700 scratch directory outside the working
# tree and installed straight to its final (gitignored) name. The previous
# "jwt_private.pem.new" staging file was NOT covered by keys/.gitignore, so a
# crash mid-rotation left an unencrypted private key that a blanket
# "git add -A" could commit. Public artifacts stay staged inside the tree so
# they can be swapped by an atomic rename; they are public key material, so a
# crash residue there is harmless.
STAGE_DIR="$(mktemp -d)"
chmod 700 "$STAGE_DIR"
cleanup() { rm -rf "$STAGE_DIR"; }
trap cleanup EXIT INT TERM

node -e '
const { generateKeyPairSync } = require("crypto");
const fs = require("fs");
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateOut = process.argv[1];
const publicOut = process.argv[2];
const jwksPath = process.argv[3];
const newKid = process.argv[4];
const oldKid = process.argv[5];
fs.writeFileSync(privateOut, privateKey.export({ type: "pkcs8", format: "pem" }));
fs.writeFileSync(publicOut, publicKey.export({ type: "spki", format: "pem" }));
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = newKid; jwk.alg = "RS256"; jwk.use = "sig";
let jwks = { keys: [] };
try { jwks = JSON.parse(fs.readFileSync(jwksPath, "utf8")); } catch (e) {}
if (!Array.isArray(jwks.keys)) jwks.keys = [];
// Publish the new kid plus the immediately previous one; drop anything older
// so jwks.json cannot accumulate unbounded stale keys.
const keep = new Set([newKid]);
if (oldKid) keep.add(oldKid);
jwks.keys = jwks.keys.filter((k) => keep.has(String(k && k.kid)));
jwks.keys.push(jwk);
fs.writeFileSync(jwksPath + ".new", JSON.stringify(jwks, null, 2));
console.log("new jwks", jwks.keys.map((k) => k.kid).join(","));
' "$STAGE_DIR/jwt_private.pem" "$KEY_DIR/jwt_public.pem.new" "$KEY_DIR/jwks.json" "$NEW_KID" "$OLD_KID"

# --- publish ----------------------------------------------------------------
# Order matters (K6R-21). The JWKS is published FIRST because it is advisory:
# src/server.ts resolves its verifier from jwt_public.pem (getJwtVerifyKey()),
# never by a JWKS lookup, so a crash between the steps below leaves the
# published JWKS advertising the PREVIOUS kid - harmless, because the JWKS
# keeps both the new and the immediately previous kid for one cycle anyway.
# The reverse order could leave the JWKS advertising a public key that the
# verifier does not hold, which is the direction that actually breaks clients.
mv -f "$KEY_DIR/jwks.json.new" "$KEY_DIR/jwks.json"
chmod 644 "$KEY_DIR/jwks.json"
# Only then swap the signing pair. The private key is installed before the
# public key that matches it: a verifier still holding the previous public key
# fails loudly (bad signature) rather than silently accepting traffic.
install -m 600 "$STAGE_DIR/jwt_private.pem" "$KEY_DIR/jwt_private.pem"
mv -f "$KEY_DIR/jwt_public.pem.new" "$KEY_DIR/jwt_public.pem"
chmod 644 "$KEY_DIR/jwt_public.pem"

echo "[rotate-keys] Done. Active kid $NEW_KID; previous kid ${OLD_KID:-$NEW_KID} kept in jwks.json for cache hygiene only."
echo "[rotate-keys] No grace window: tokens signed by ${OLD_KID:-$NEW_KID} fail as soon as the service restarts."
echo "[rotate-keys] Reload session: systemctl restart orbitdeck-session"
echo "[rotate-keys] Verify: curl https://api.orbitdeck.in/.well-known/jwks.json | jq .keys[].kid"
