# OrbitDeck JWT Keys — I4 RS256

## Files
- `jwt_private.pem` (1704 bytes, PKCS#8, `openssl genrsa 2048` or `node crypto.generateKeyPairSync`) — **never commit** (gitignored via `.gitignore`).
- `jwt_public.pem` (451 bytes) — exposed via `/.well-known/jwks.json`.
- `jwks.json` — JWKS with `kid: orbitdeck-1`, `alg: RS256`, `use: sig`. Auto-generated from `jwt_public.pem` via `node crypto.createPublicKey().export({format:'jwk'})`.

## Rotation (monthly)
`keys/rotate-keys.sh` generates `orbitdeck-2`, updates `jwks.json` to `{keys:[old,new]}` with dual-kid for 48h grace, then `orbitdeck-1` removed. Called via cron:

```crontab
0 3 1 * * /opt/orbitdeck/keys/rotate-keys.sh >> /var/log/jwks-rotate.log 2>&1
```

## Server Behavior `src/server.ts:14`
- If `keys/jwt_private.pem` + `jwt_public.pem` exist and `JWT_PRIVATE_KEY` env not set, server auto-loads from file system.
- If both env + files present, env takes precedence.
- `JWT_ALGO` derived: `RS256` when both keys, else `HS256`.
- `/.well-known/jwks.json:257` serves `keys/jwks.json` if exists, else derives JWK live from `jwt_public.pem`.
- Token `expiresIn: 90m` (`5400s`) not 12h per `server.ts:38`.

## Mumbai Prod
```bash
cp keys/jwt_private.pem /opt/orbitdeck/secrets/jwt_private.pem && chmod 600 /opt/orbitdeck/secrets/jwt_private.pem
cp keys/jwks.json /opt/orbitdeck/keys/jwks.json
systemctl restart orbitdeck-session
curl https://api.orbitdeck.in/.well-known/jwks.json | jq .keys[0].kid
```
Verify `node -e "const jwt=require('jsonwebtoken'); console.log(jwt.decode(token))"` header `alg: RS256 kid: orbitdeck-1`.
