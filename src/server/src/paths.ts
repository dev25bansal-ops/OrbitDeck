import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * W59/ISS-08 (modularization): package-root resolution.
 *
 * Extracted from server.ts so route modules can anchor paths to the SERVER
 * package (rather than to wherever their own file happens to live) without
 * importing server.ts — which would be an import cycle, because server.ts
 * registers the routes they provide.
 *
 * The ambiguity this resolves: the same source file runs from two locations
 * depending on how it is launched —
 *   • tsx dev      : src/server/src/        (so `__dirname/../..` is the package)
 *   • built        : dist/server/src/       (one level deeper)
 * So neither a fixed `../..` nor a fixed `../../..` is correct in both. Hence
 * the bounded walk-up: find the directory that actually looks like the package
 * root (has BOTH package.json and src/), and fall back to the historical
 * dist-relative path if the walk exhausts.
 */
function resolveServerPackageDir(): string {
  let dir = __dirname;
  for (let i = 0; i < 4; i++) {
    if (fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'src'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(__dirname, '../..');
}

export const SERVER_PKG_DIR = resolveServerPackageDir();
