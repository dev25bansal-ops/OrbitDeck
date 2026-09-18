#!/bin/bash
# I4: Monthly JWT rotation — generates new kid orbitdeck-{N+1}, keeps old for 48h grace
set -e
KEY_DIR="$(cd "$(dirname "$0")" && pwd)"
OLD_KID="orbitdeck-1"
NEW_KID="orbitdeck-2"
# If jwks.json already has orbitdeck-2, rotate to orbitdeck-1
if grep -q "orbitdeck-2" "$KEY_DIR/jwks.json" 2>/dev/null; then
  OLD_KID="orbitdeck-2"
  NEW_KID="orbitdeck-1"
fi
echo "[rotate-keys] $OLD_KID -> $NEW_KID at $(date -u +%Y-%m-%dT%H:%M:%SZ)"

# Generate new 2048-bit RSA
node -e "
const {generateKeyPairSync}=require('crypto');
const fs=require('fs');
const {privateKey, publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
fs.writeFileSync('$KEY_DIR/jwt_private.pem.new', privateKey.export({type:'pkcs8',format:'pem'}));
fs.writeFileSync('$KEY_DIR/jwt_public.pem.new', publicKey.export({type:'spki',format:'pem'}));
const jwk=publicKey.export({format:'jwk'}); jwk.kid='$NEW_KID'; jwk.alg='RS256'; jwk.use='sig';
const oldJwks=JSON.parse(fs.readFileSync('$KEY_DIR/jwks.json','utf8'));
oldJwks.keys=oldJwks.keys.filter(k=>k.kid!=='$NEW_KID');
oldJwks.keys.push(jwk);
// Keep old kid for grace period — will be pruned next month
fs.writeFileSync('$KEY_DIR/jwks.json.new', JSON.stringify(oldJwks,null,2));
console.log('new jwks', oldJwks.keys.map(k=>k.kid).join(','));
"

# Atomic replace with grace period
mv "$KEY_DIR/jwt_private.pem.new" "$KEY_DIR/jwt_private.pem"
mv "$KEY_DIR/jwt_public.pem.new" "$KEY_DIR/jwt_public.pem"
mv "$KEY_DIR/jwks.json.new" "$KEY_DIR/jwks.json"
chmod 600 "$KEY_DIR/jwt_private.pem"
chmod 644 "$KEY_DIR/jwt_public.pem" "$KEY_DIR/jwks.json"
echo "[rotate-keys] Done. New kid $NEW_KID active, $OLD_KID retained for 48h. Reload session: systemctl restart orbitdeck-session"
echo "[rotate-keys] Verify: curl https://api.orbitdeck.in/.well-known/jwks.json | jq .keys[].kid"
