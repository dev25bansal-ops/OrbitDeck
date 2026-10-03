/**
 * D-mcc audit 2026-09-30 -- K3-55, K3-43, K3R-28.
 *
 * K3-55 and K3-43 lock groundWallMath.ts; K3R-28 locks CommandConsole.tsx.
 *
 * K3-55 is the only one of the three with an observable runtime difference, so
 * it carries a BEHAVIOURAL red test (Date-construction counting). K3-43 and
 * K3R-28 are pure dead-code removals with no reachable input that distinguishes
 * them -- the pre-fix and post-fix return values are identical by construction
 * -- so each pairs behaviour-pinning tests with a STRUCTURAL assertion that is
 * red against the pre-fix bytes.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { formatUtcHms, kpOverlayInfo, type KpReading } from '../../src/components/mcc/groundWallMath';

/**
 * Locate the module directory from the vitest root. `import.meta.url` is not a
 * file: URL under the vitest transform pipeline, so it cannot be handed to
 * readFileSync -- resolve from cwd instead, tolerating either invocation root.
 */
function findMccDir(): string {
  for (const base of [process.cwd(), resolve(process.cwd(), 'src/web')]) {
    const dir = resolve(base, 'src/components/mcc');
    if (existsSync(join(dir, 'groundWallMath.ts'))) return dir;
  }
  throw new Error('cannot locate src/components/mcc from ' + process.cwd());
}

const MCC_DIR = findMccDir();
const groundWallSource = readFileSync(join(MCC_DIR, 'groundWallMath.ts'), 'utf8');
const commandConsoleSource = readFileSync(join(MCC_DIR, 'CommandConsole.tsx'), 'utf8');

describe('K3-55: formatUtcHms rejects a non-finite epoch BEFORE constructing a Date', () => {
  /**
   * Replaces the global Date with a counting subclass for the duration of one
   * synchronous call. `new Date(...)` resolves globalThis.Date at call time, so
   * formatUtcHms picks this up.
   */
  function countDateConstructions(fn: () => void): number {
    const g = globalThis as unknown as { Date: unknown };
    const RealDate = g.Date as DateConstructor;
    let constructions = 0;
    class CountingDate extends RealDate {
      constructor(value?: number) {
        super(value as number);
        constructions += 1;
      }
    }
    g.Date = CountingDate;
    try {
      fn();
    } finally {
      g.Date = RealDate;
    }
    return constructions;
  }

  it('allocates no Date at all for NaN (pre-fix: 1 Invalid Date built, then discarded)', () => {
    expect(countDateConstructions(() => formatUtcHms(Number.NaN))).toBe(0);
  });

  it('allocates no Date at all for +Infinity / -Infinity', () => {
    expect(countDateConstructions(() => formatUtcHms(Number.POSITIVE_INFINITY))).toBe(0);
    expect(countDateConstructions(() => formatUtcHms(Number.NEGATIVE_INFINITY))).toBe(0);
  });

  it('still formats a finite epoch, and still builds exactly one Date for it', () => {
    expect(formatUtcHms(Date.UTC(2026, 8, 30, 4, 5, 6))).toBe('04:05:06');
    expect(countDateConstructions(() => formatUtcHms(Date.UTC(2026, 8, 30, 4, 5, 6)))).toBe(1);
  });

  it('renders the placeholder for non-finite input and for an out-of-range epoch', () => {
    expect(formatUtcHms(Number.NaN)).toBe('--:--:--');
    expect(formatUtcHms(Number.POSITIVE_INFINITY)).toBe('--:--:--');
    // finite but beyond the ECMAScript Date range -> Invalid Date, kept by the
    // second guard.
    expect(formatUtcHms(8.64e15 + 2)).toBe('--:--:--');
  });
});

describe('K3-43: kpOverlayInfo has one guard and one printable value', () => {
  const fresh = (kp: number | null): KpReading => ({
    kp,
    timestampMs: Date.UTC(2026, 8, 30, 12, 0, 0),
    fetchedAtMs: Date.UTC(2026, 8, 30, 12, 0, 0),
  });
  const NOW = Date.UTC(2026, 8, 30, 12, 1, 0);

  it('prints the value for a fresh reading', () => {
    expect(kpOverlayInfo(fresh(5.3), NOW).valueLabel).toBe('5.3');
    expect(kpOverlayInfo(fresh(0), NOW).valueLabel).toBe('0.0');
  });

  it('withholds the value when there is no Kp data', () => {
    const info = kpOverlayInfo(fresh(null), NOW);
    expect(info.valueLabel).toBeNull();
    expect(info.noData).toBe(true);
    expect(info.band).toBe('UNKNOWN');
  });

  it('withholds the value when the reading is stale', () => {
    const info = kpOverlayInfo(fresh(7.7), Date.UTC(2026, 8, 30, 13, 0, 0));
    expect(info.valueLabel).toBeNull();
    expect(info.stale).toBe(true);
  });

  it('no longer carries the unreachable third ternary arm', () => {
    const fn = groundWallSource.slice(groundWallSource.indexOf('export function kpOverlayInfo'));
    // RED on pre-fix bytes: the inner `reading.kp === null` arm was unreachable.
    expect(fn).not.toContain('reading.kp === null ? null');
    expect(fn).toContain('const valueLabel = eff.stale || kp === null ? null : kp.toFixed(1);');
  });
});

describe('K3R-28: the dead nullish fallback is gone from the command path', () => {
  it('no longer coalesces split(...)[0] to an empty string', () => {
    // RED on pre-fix bytes: String.prototype.split always yields >= 1 element,
    // so `[0]` is never nullish and the fallback was unobservable.
    // Scoped to K3R-28's own call site: two further `split(...)[0] ?? ''`
    // siblings (lines 383/418) are the same dead class but are NOT part of this
    // finding and were deliberately left untouched.
    const callSite = commandConsoleSource
      .split(/\r?\n/)
      .filter((line) => line.includes('notAuthorizedForSeat(raw.trim()'));
    expect(callSite).toHaveLength(1);
    expect(callSite[0]).not.toContain("?? ''");
    expect(callSite[0]).toContain('split(/\\s+/)[0], vocabulary)');
  });
});
