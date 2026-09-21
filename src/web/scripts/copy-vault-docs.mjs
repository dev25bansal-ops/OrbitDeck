// W68 — VaultViewer build decoupling.
// The modal imports 5 vault markdowns via ?raw. They used to resolve with 5-level
// `../` escapes into ../../OrbitDeckVault, which hard-fails any build context that
// doesn't have the vault as a sibling (CI checkouts, Docker — .dockerignore re-includes
// them at mirrored depth). This script snapshots the 5 docs INTO the web package at
// prebuild so the app builds from its own tree. Run: node scripts/copy-vault-docs.mjs
//
// D-18 hardening: a deleted/renamed vault doc previously shipped LAST MONTH'S text
// into the product behind a one-line warning (exit 0). Now: any missing source doc
// FAILS the build (exit 1), and the copied set is recorded in a digest manifest
// (.vault-doc-digests.json) that `--check` re-validates against the vault sources —
// the same digest-gate pattern the ONNX parity step uses.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(webRoot, '..', '..');
const vault = join(repoRoot, 'OrbitDeckVault');
const outDir = join(webRoot, 'src', 'data', 'vault-snapshot');
const manifestPath = join(outDir, '.vault-doc-digests.json');

const docs = [
  ['Corrected Claims v2.md', '10 Research'],
  ['Slingshot Watch.md', '30 Competitors'],
  ['Constellation Fleet Specifications.md', '10 Research'],
  ['Data Assets.md', '10 Research'],
  ['Evidence Base.md', '10 Research'],
];

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function docSource(name) {
  const entry = docs.find(([n]) => n === name);
  if (!entry) return null;
  return join(vault, entry[1], name);
}

if (process.argv.includes('--check')) {
  // Digest gate: recompute hashes from the vault sources and compare against the
  // manifest written by the last prebuild copy. Catches a partial/failed copy and
  // any post-copy tampering; exits 1 on ANY discrepancy.
  const failures = [];
  if (!existsSync(manifestPath)) {
    failures.push('digest manifest missing — run the prebuild copy first');
  } else {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (e) {
      failures.push(`digest manifest unparseable: ${e?.message ?? e}`);
      manifest = null;
    }
    if (manifest) {
      for (const [name] of docs) {
        const source = docSource(name);
        if (!source || !existsSync(source)) {
          failures.push(`vault source missing: ${name}`);
          continue;
        }
        const actual = sha256Hex(readFileSync(source));
        if (manifest[name] !== actual) {
          failures.push(`digest mismatch for ${name}: snapshot does not match the vault source`);
        }
        const outFile = join(outDir, name);
        if (!existsSync(outFile) || readFileSync(outFile).length === 0) {
          failures.push(`snapshot missing or empty: ${name}`);
        }
      }
    }
  }
  if (failures.length) {
    for (const f of failures) console.error(`[copy-vault-docs] CHECK FAILED: ${f}`);
    process.exit(1);
  }
  console.log(`[copy-vault-docs] digest check OK: ${docs.length}/${docs.length} snapshots match vault sources`);
  process.exit(0);
}

mkdirSync(outDir, { recursive: true });
const missing = [];
for (const [name, sub] of docs) {
  const src = join(vault, sub, name);
  if (!existsSync(src)) {
    missing.push(src);
    continue;
  }
  cpSync(src, join(outDir, name));
}
if (missing.length) {
  // D-18: fail the build — a deleted/renamed vault doc must not ship a stale
  // snapshot into the product with only a console warning.
  for (const m of missing) console.error(`[copy-vault-docs] FATAL missing vault doc: ${m}`);
  console.error('[copy-vault-docs] refusing to build with a stale snapshot — restore the vault doc or update the docs list.');
  process.exit(1);
}
const manifest = {};
for (const [name] of docs) {
  manifest[name] = sha256Hex(readFileSync(docSource(name)));
}
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`[copy-vault-docs] synced ${docs.length}/${docs.length} vault docs → src/data/vault-snapshot/ (+ digest manifest)`);