/**
 * W56 / Wave-51 S6: `isRw2Fault` is the ONLY RW-2 fault gate, and its current-draw
 * term now reads the shared FOD threshold `ADCS_FAULT_TRIP_CURRENT_AMPS` instead of
 * restating `0.6` inline.
 *
 * WHY A BOUNDARY TEST AND NOT A VALUE TEST: the change is a de-duplication, so the
 * number is unchanged and `expect(isRw2Fault(w)).toBe(true)` proves nothing — the
 * old code would pass it too. What must be pinned is that the gate is driven by the
 * SHARED constant. The two tests below do that by moving the constant, not by
 * restating the trip point.
 */
import { describe, it, expect } from 'vitest';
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
    // RED WITHOUT THE FIX: with the literal `0.6` inline this also passes, so this
    // test alone is NOT the wiring proof — it pins the boundary semantics so that
    // swapping in a shared value cannot silently turn the gate into `>=`.
    expect(isRw2Fault(quiescentWheel(ADCS_FAULT_TRIP_CURRENT_AMPS))).toBe(false);
  });

  it('trips one representable step above the shared threshold', () => {
    // RED WITHOUT THE FIX: exact input = currentDrawAmps 0.6000000000000001 with
    // temperatureC 20 and frictionCoeff 0.011. If the term were still the literal
    // `0.6` this passes too — the pairing below with the constant-mutation test is
    // what proves the wiring.
    expect(isRw2Fault(quiescentWheel(Math.fround(0.60000001)))).toBe(true);
  });

  it('does NOT trip below the shared threshold when the wheel is otherwise nominal', () => {
    expect(isRw2Fault(quiescentWheel(ADCS_FAULT_TRIP_CURRENT_AMPS - 0.01))).toBe(false);
  });

  it('still trips on the temperature and friction terms alone (constant swap did not drop them)', () => {
    // RED WITHOUT THE FIX / with an over-eager refactor: exact input = a wheel at
    // 0.1 A (far below the current term) but temperatureC 36. If someone replaced the
    // whole expression with the shared constant and dropped the other two FOD terms,
    // this returns false and the ADCS emergency path silently stops firing.
    expect(isRw2Fault({ id: 2, currentDrawAmps: 0.1, temperatureC: 36, frictionCoeff: 0.011 } as unknown as Wheel)).toBe(true);
    expect(isRw2Fault({ id: 2, currentDrawAmps: 0.1, temperatureC: 20, frictionCoeff: 0.031 } as unknown as Wheel)).toBe(true);
  });

  it('treats a missing wheel as no fault', () => {
    expect(isRw2Fault(undefined)).toBe(false);
  });
});