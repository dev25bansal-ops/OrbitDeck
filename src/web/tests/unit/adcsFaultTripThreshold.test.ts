/**
 * W56 / Wave-51 S6: `isRw2Fault` is the ONLY RW-2 fault gate, and its current-draw
 * term reads the shared FOD threshold `ADCS_FAULT_TRIP_CURRENT_AMPS` instead of
 * restating `0.6` inline.
 *
 * WHY A BOUNDARY TEST AND NOT A VALUE TEST: the change is a de-duplication, so the
 * number is unchanged and `expect(isRw2Fault(w)).toBe(true)` proves nothing — the
 * old code would pass it too. What must be pinned is that the gate is driven by the
 * SHARED constant.
 *
 * VACUITY FIX (this audit): the original file CLAIMED its value cases were "the
 * pairing below with the constant-mutation test [that] proves the wiring" — and
 * SHIPPED no such test. There was no `vi.mock` anywhere in it, so every case read the
 * real 0.6 from both the test and the gate and the file passed identically whichever
 * way the production gate was written.
 *
 * RED-ON-REVERT PROOF (the exact probe run):
 *   1. copy src/services/saraswatiToolUseService.ts
 *   2. edit `rw2.currentDrawAmps > ADCS_FAULT_TRIP_CURRENT_AMPS` → `> 0.6`
 *   3. npx vitest run tests/unit/adcsFaultTripThreshold.test.ts
 *   → Test Files 1 passed (1) / Tests 6 passed (6)      ← the file proved NOTHING
 *   4. restore the file (git status clean, grep shows the shared symbol again)
 *
 * The `describe` block at the bottom of this file is that missing proof. It builds a
 * SECOND module graph whose `@shared/fodThresholds` publishes a DISPLACED trip point
 * (1.5 A) and drives the real production gate from it. `vi.doMock` + `vi.resetModules`
 * give the re-imported service module graph its own binding, while the main-thread
 * import keeps the shipped 0.6, so both verdicts are observed side by side.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { isRw2Fault } from '../../src/services/saraswatiToolUseService';
import { ADCS_FAULT_TRIP_CURRENT_AMPS } from '@shared/fodThresholds';

type Wheel = Parameters<typeof isRw2Fault>[0];

/** A wheel that trips on NO term, so only currentDrawAmps can decide the verdict. */
const quiescentWheel = (currentDrawAmps: number): Wheel =>
  ({
    id: 2,
    currentDrawAmps,
    // Deliberately below the 35 degC and 0.03 mu terms.
    temperatureC: 20,
    frictionCoeff: 0.011,
  }) as unknown as Wheel;

describe('isRw2Fault — shared ADCS trip threshold (W56 S6)', () => {
  it('exports a finite, positive trip current from the shared FOD table', () => {
    // RED WITHOUT THE FIX: if the constant were absent/misnamed the import would be
    // `undefined`, and `NaN`-style checks here would not catch a wrong magnitude —
    // this pins that the shared table actually publishes a usable number.
    expect(ADCS_FAULT_TRIP_CURRENT_AMPS).toBe(0.6);
    expect(Number.isFinite(ADCS_FAULT_TRIP_CURRENT_AMPS)).toBe(true);
  });

  it('does NOT trip exactly AT the shared threshold (the gate is strict >)', () => {
    // Boundary semantics, so that swapping in a shared value cannot silently turn
    // the gate into `>=`.
    expect(isRw2Fault(quiescentWheel(ADCS_FAULT_TRIP_CURRENT_AMPS))).toBe(false);
  });

  it('trips one representable step above the shared threshold', () => {
    // Exact input = currentDrawAmps 0.6000000000000001 with temperatureC 20 and
    // frictionCoeff 0.011. Passes with an inline literal too — the wiring test at
    // the bottom is what makes it mean something.
    expect(isRw2Fault(quiescentWheel(Math.fround(0.60000001)))).toBe(true);
  });

  it('does NOT trip below the shared threshold when the wheel is otherwise nominal', () => {
    expect(isRw2Fault(quiescentWheel(ADCS_FAULT_TRIP_CURRENT_AMPS - 0.01))).toBe(false);
  });

  it('still trips on the temperature and friction terms alone (constant swap did not drop them)', () => {
    // Exact input = a wheel at 0.1 A (far below the current term) but temperatureC 36.
    // If someone replaced the whole expression with the shared constant and dropped
    // the other two FOD terms, this returns false and the ADCS emergency path stops.
    expect(isRw2Fault({ id: 2, currentDrawAmps: 0.1, temperatureC: 36, frictionCoeff: 0.011 } as unknown as Wheel)).toBe(true);
    expect(isRw2Fault({ id: 2, currentDrawAmps: 0.1, temperatureC: 20, frictionCoeff: 0.031 } as unknown as Wheel)).toBe(true);
  });

  it('treats a missing wheel as no fault', () => {
    expect(isRw2Fault(undefined)).toBe(false);
  });
});

/**
 * THE WIRING PROOF the docblock promised and never shipped.
 *
 * The discriminating input is a wheel drawing 1.0 A: above the shipped 0.6 A trip
 * point and below the displaced 1.5 A one. If the gate reads the shared constant the
 * two verdicts DIFFER; if it still restates the literal `0.6` they are identical and
 * the de-duplication is unproven.
 */
describe('isRw2Fault — the gate follows the SHARED constant (the de-duplication proof)', () => {
  afterEach(() => {
    vi.doUnmock('@shared/fodThresholds');
    vi.resetModules();
  });

  it('a 1.0 A draw trips on the shipped 0.6 A table but NOT when the shared constant moves to 1.5 A', async () => {
    // Main-thread graph: the shipped shared constant is 0.6.
    expect(ADCS_FAULT_TRIP_CURRENT_AMPS).toBe(0.6);
    const wheel = quiescentWheel(1.0);
    expect(
      isRw2Fault(wheel),
      '1.0 A is above the shipped 0.6 A trip point, so the real gate must trip',
    ).toBe(true);

    // A SECOND module graph, in which the shared FOD table publishes 1.5 A. The
    // re-imported service resolves its `@shared/fodThresholds` import against the
    // mock, so its gate compares against 1.5 — if it reads the shared constant at all.
    // Partial mock: the service's transitive graph (physicsEngine) also needs the
    // module's other exports, so only the one binding is displaced.
    vi.resetModules();
    vi.doMock('@shared/fodThresholds', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@shared/fodThresholds')>();
      return { ...actual, ADCS_FAULT_TRIP_CURRENT_AMPS: 1.5 };
    });
    const displaced = await import('../../src/services/saraswatiToolUseService');

    expect(
      displaced.isRw2Fault(wheel),
      'the gate still trips at 1.0 A ⇒ it is NOT reading the shared constant ' +
        '(it restates the literal 0.6), so every boundary case above proves nothing',
    ).toBe(false);

    // …and the displaced graph's gate is genuinely live, not vacuous or absent:
    // 1.6 A is above ITS threshold, so it trips there.
    expect(displaced.isRw2Fault(quiescentWheel(1.6))).toBe(true);
    // …and it still honours the two terms the shared constant does NOT cover.
    expect(displaced.isRw2Fault({ id: 2, currentDrawAmps: 0.1, temperatureC: 36, frictionCoeff: 0.011 } as unknown as Wheel)).toBe(true);
  });
});
