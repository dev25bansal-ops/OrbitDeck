// W68 — VaultViewer build decoupling.
// The modal imports 5 vault markdowns via ?raw. They used to resolve with 5-level
// `../` escapes into ../../OrbitDeckVault, which hard-fails any build context that
// doesn't have the vault as a sibling (CI checkouts, Docker — .dockerignore re-includes
// them at mirrored depth). This script snapshots the 5 docs INTO the web package at
// prebuild so the app builds from its own tree. Run: node scripts/copy-vault-docs.mjs
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(webRoot, '..', '..');
const vault = join(repoRoot, 'OrbitDeckVault');
const outDir = join(webRoot, 'src', 'data', 'vault-snapshot');

const docs = [
  ['Corrected Claims v2.md', '10 Research'],
  ['Slingshot Watch.md', '30 Competitors'],
  ['Constellation Fleet Specifications.md', '10 Research'],
  ['Data Assets.md', '10 Research'],
  ['Evidence Base.md', '10 Research'],
];

mkdirSync(outDir, { recursive: true });
let missing = 0;
for (const [name, sub] of docs) {
  const src = join(vault, sub, name);
  if (!existsSync(src)) {
    console.warn(`[copy-vault-docs] WARN missing: ${src} (stale snapshot will be used)`);
    missing++;
    continue;
  }
  cpSync(src, join(outDir, name));
}
console.log(`[copy-vault-docs] synced ${docs.length - missing}/${docs.length} vault docs → src/data/vault-snapshot/`);
if (missing) process.exitCode = 0; // stale snapshot keeps the build green; warn is enough
