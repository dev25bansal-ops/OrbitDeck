/**
 * S1-5 (defect audit, Medium P2) — the ESA-ADB byte-index cache must cover the
 * whole channel universe.
 *
 * THE DEFECT. `ESA_ADB_INDEX_CACHE_CAP` was 32 while the ESA-ADB Mission 1
 * conversion ships 76 channels (`datasets/raw/esa_adb/csv/manifest.json`:
 * 76 converted entries, one CSV each, 129-510 MB). Eviction was FIFO on
 * insertion order, so warming a 33rd channel silently dropped the first —
 * and every dropped index costs a full re-scan of a multi-hundred-MB CSV on
 * its next read. `GET /api/telemetry/esaadb/:channel` is anonymous at
 * 30 req/min/IP and the channel name is attacker-chosen, so a client cycling
 * 33+ REAL channel names (all of which pass the route's existsSync check)
 * defeats the cache entirely and forces one full scan per request.
 *
 * THE CONTRACT PINNED HERE.
 *   1. The cap is at least the shipped channel count (76), so ONE warm pass
 *      over the whole universe sticks. (Per-index memory is tiny: the largest
 *      channel is 19.3M rows → ≤ ceil(19.3M/50_000)+1 ≈ 387 stride offsets
 *      ≈ 3 KB.)
 *   2. The cache is LRU: a HIT refreshes recency, so sweeping cold channels
 *      cannot evict a hot one.
 *   3. The cache stays BOUNDED — a sweep past the cap still evicts (the fix
 *      is "cover the universe", not "remove the bound").
 *
 * RED-FIRST EVIDENCE (pre-fix): warming 76 channels leaves only the last 32
 * cached — `esaAdbIndexCache.has('s15_warm_0')` is false and re-requesting
 * channel 0 triggers a NEW build (a fresh object, a `miss` increment).
 *
 * Nothing here touches datasets/raw: every index is built from a tiny temp
 * CSV via the W56 `filePath`/`bufferSize` test hooks. No HTTP requests.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// JWT env freeze before import (telemetryRoutes.test.ts pattern — server.ts
// picks the algo at module load).
const KEYS_DIR = path.resolve(__dirname, '../keys');
if (fs.existsSync(path.join(KEYS_DIR, 'jwt_private.pem')) && fs.existsSync(path.join(KEYS_DIR, 'jwt_public.pem'))) {
  process.env.JWT_PRIVATE_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_private.pem'), 'utf8');
  process.env.JWT_PUBLIC_KEY = fs.readFileSync(path.join(KEYS_DIR, 'jwt_public.pem'), 'utf8');
}

// The repo-shipped conversion manifest (skipped gracefully on a CI checkout,
// which does not carry gitignored datasets/).
const MANIFEST_PATH = path.resolve(__dirname, '../../../datasets/raw/esa_adb/csv/manifest.json');
const HAS_MANIFEST = fs.existsSync(MANIFEST_PATH);

// ESA-ADB Mission 1 ships 76 converted channels (manifest.json, checked on a
// dev checkout). The cache contract must cover that universe in one pass.
const CHANNEL_UNIVERSE = 76;

let getEsaAdbIndex: typeof import('../src/server.js').__test__.getEsaAdbIndex;
let esaAdbIndexCache: typeof import('../src/server.js').__test__.esaAdbIndexCache;
let esaAdbIndexInFlight: typeof import('../src/server.js').__test__.esaAdbIndexInFlight;
let esaAdbIndexHitsTotal: typeof import('../src/server.js').__test__.esaAdbIndexHitsTotal;
let CAP: number | undefined;

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitdeck-esaadb-s15-'));
const touchedChannels: string[] = [];

beforeAll(async () => {
  const mod = await import('../src/server.js');
  getEsaAdbIndex = mod.__test__.getEsaAdbIndex;
  esaAdbIndexCache = mod.__test__.esaAdbIndexCache;
  esaAdbIndexInFlight = mod.__test__.esaAdbIndexInFlight;
  esaAdbIndexHitsTotal = mod.__test__.esaAdbIndexHitsTotal;
  // The cap is exported from the telemetry route module directly (server.ts's
  // test surface predates it and is not ours to extend). A dynamic import
  // keeps a MISSING export an `undefined` value — a clean assertion failure —
  // instead of a module-link error.
  const telemetry = (await import('../src/routes/telemetry.js')) as { ESA_ADB_INDEX_CACHE_CAP?: number };
  CAP = telemetry.ESA_ADB_INDEX_CACHE_CAP;
});

afterAll(() => {
  if (esaAdbIndexCache) {
    for (const channel of touchedChannels) {
      esaAdbIndexCache.delete(channel);
      esaAdbIndexInFlight.delete(channel);
    }
  }
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

/** Write a tiny temp CSV and build its index through the real builder. */
async function warm(prefix: string, i: number): Promise<{ channel: string; entry: NonNullable<Awaited<ReturnType<typeof getEsaAdbIndex>>> }> {
  const channel = `s15_${prefix}_${i}`;
  const file = path.join(TMP_DIR, `${channel}.csv`);
  fs.writeFileSync(file, `time,value\nt1,${i}\nt2,${i + 1}\nt3,${i + 2}\n`, 'utf8');
  touchedChannels.push(channel);
  const entry = await getEsaAdbIndex(channel, file, 64);
  expect(entry, `index build for ${channel} returned null`).not.toBeNull();
  return { channel, entry: entry! };
}

describe('S1-5: ESA-ADB index cache covers the channel universe', () => {
  it('the cache cap is at least the shipped channel universe', () => {
    // RED-FIRST: pre-fix the cap (32) is not even exported — this fails with
    // `expected undefined to be greater than or equal to 76`.
    expect(CAP).toBeDefined();
    expect(CAP!).toBeGreaterThanOrEqual(CHANNEL_UNIVERSE);
  });

  it.skipIf(!HAS_MANIFEST)('the cap covers the channel count the conversion manifest actually ships', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as { converted: unknown[] };
    expect(CAP!).toBeGreaterThanOrEqual(manifest.converted.length);
  });

  it('one warm pass over all 76 channels sticks, and re-requesting the first is a cache hit', async () => {
    const first = await warm('warm', 0);
    for (let i = 1; i < CHANNEL_UNIVERSE; i++) {
      await warm('warm', i);
    }

    // Every channel of the universe is still cached after ONE warm pass.
    // Pre-fix: only the last 32 survive — s15_warm_0 is gone at i = 0.
    for (let i = 0; i < CHANNEL_UNIVERSE; i++) {
      expect(
        esaAdbIndexCache.has(`s15_warm_${i}`),
        `channel s15_warm_${i} was evicted by warming later channels`,
      ).toBe(true);
    }

    // Re-requesting the first channel is a HIT: the SAME index object, and no
    // new build (a rebuild would bump the miss counter).
    const missesBefore = esaAdbIndexHitsTotal.miss;
    const again = await getEsaAdbIndex(first.channel, path.join(TMP_DIR, `${first.channel}.csv`), 64);
    expect(again).toBe(first.entry);
    expect(esaAdbIndexHitsTotal.miss).toBe(missesBefore);
  });

  it('an LRU hit refreshes recency, so a sweep of cold channels cannot evict a hot one', async () => {
    // This test needs the fixed cap to fill the cache precisely.
    expect(CAP).toBeDefined();
    const cap = CAP!;
    for (let i = 0; i < cap; i++) await warm('lru', i);
    expect(esaAdbIndexCache.size).toBe(cap);
    expect(esaAdbIndexCache.has('s15_lru_0')).toBe(true);

    // A hit on lru_0 makes it the MOST recently used entry.
    const hitsBefore = esaAdbIndexHitsTotal.hit;
    await getEsaAdbIndex('s15_lru_0', path.join(TMP_DIR, 's15_lru_0.csv'), 64);
    expect(esaAdbIndexHitsTotal.hit).toBe(hitsBefore + 1);

    // One more insertion must evict the least-recently-used entry (lru_1),
    // not the freshly hit lru_0.
    await warm('lru', cap);
    expect(esaAdbIndexCache.has('s15_lru_0'), 'a hot channel was evicted under LRU').toBe(true);
    expect(esaAdbIndexCache.has('s15_lru_1'), 'the least-recently-used channel survived eviction').toBe(false);
    expect(esaAdbIndexCache.size).toBe(cap);
  });

  it('the cache stays bounded: a sweep past the cap still evicts', async () => {
    expect(CAP).toBeDefined();
    const cap = CAP!;
    const total = cap + 32;
    for (let i = 0; i < total; i++) await warm('bounded', i);

    // The fix is "cover the universe", NOT "remove the bound": capacity is
    // still enforced, and the oldest insert of the sweep is gone while the
    // newest survives.
    expect(esaAdbIndexCache.size).toBe(cap);
    expect(esaAdbIndexCache.has('s15_bounded_0')).toBe(false);
    expect(esaAdbIndexCache.has(`s15_bounded_${total - 1}`)).toBe(true);
  });
});