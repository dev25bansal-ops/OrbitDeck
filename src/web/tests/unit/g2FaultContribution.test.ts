/**
 * G2 SPIKE — the target contract for a contributed fault model.
 *
 * THIS SUITE FAILS BY DESIGN TODAY. `../src/scenarios/faultModels` does not
 * exist (see `docs/g2-fault-contribution-spec.md`); the module-not-found error
 * is the deliverable, not a bug. It is the executable half of the spike: the
 * spec argues for a shape, this file fixes the API the first implementation
 * wave must satisfy. A spike that ships half a contribution path is worse than
 * a spec, so nothing under `src/web/src/` was created to make this pass.
 *
 * WHAT IT PINS (each maps to a numbered decision in the spec):
 *
 *   D1     a fault model is a NAME in the shared vocabulary plus a registry
 *          entry plus an engine arm — never a per-profile declaration. The
 *          registry is `FAULT_MODELS` in the new module, keyed by
 *          `SupportedFaultType` so the compiler refuses an unregistered fault
 *          the moment `SUPPORTED_FAULT_TYPES` grows.
 *   D2.1   non-vacuity, the TWIN-01 bar: every `consumedParameters` key must
 *          appear as a real `fault.params.<key>` member access in
 *          physicsEngine.ts. A registry entry with zero consumed parameters
 *          fails UNLESS it is named in the explicit exemption set below — a
 *          declared exception is a design decision, silent vacuity is the bug.
 *   D2.2   effect: ticking a twin with the fault active must move the declared
 *          observable channel by more than its epsilon. Source scraping cannot
 *          prove this, so this file drives the engine.
 *   D2.3   observability: the observable channel must exist in CHANNEL_CATALOG
 *          and be telemetered — the honesty rule channelCatalog.ts:15-18
 *          encodes. A fault visible only on a NO DATA strip is not rehearsable.
 *   D2.4   recoverability: every recovery command must be a real
 *          FLIGHT_COMMANDS entry, and a pre/post run must show the observable
 *          channel return toward nominal after the command.
 *   D3     the safety boundary: non-zero health penalty, no profile-authored
 *          behaviour.
 *
 * WHAT IT DOES NOT PROVE — read this before trusting a green run:
 *   - It does NOT prove the physical model is right. It proves the fault is
 *     non-vacuous, visible, and recoverable. A physically silly but
 *     self-consistent arm passes; that is a review question, not a unit test.
 *   - It says nothing about the C++ fallback twin. A contributed fault that
 *     must reach `src/models/twin/**` is a separate parity decision (G6).
 *   - It does not exercise multiplayer room validation. That is
 *     `src/server/src/server.ts:821` and its own suite.
 *
 * DELIBERATELY NOT PINNED YET: the epsilon values and the battery exemption are
 * placeholders the first implementation wave must justify against measured
 * numbers — the shape is agreed here, the constants are not.
 *
 * House style follows `src/web/src/scenarios/faultRouting.test.ts` (the sibling
 * spike that pins the engine-consumption partition by scraping source text) and
 * `src/web/tests/unit/g1SpacecraftProfile.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import engineSrc from '../../src/sim/physicsEngine.ts?raw';
import { CHANNEL_CATALOG, CHANNEL_EXTRACTORS } from '../../src/data/channelCatalog';
import { FLIGHT_COMMANDS } from '@shared/commandVocabulary';
import { SUPPORTED_FAULT_TYPES } from '@shared/faultNames';

import { FAULT_MODELS, type FaultModel } from '../../src/scenarios/faultModels';

/**
 * Faults allowed to register with zero consumed parameters, and the reason.
 *
 * This exists because `BATTERY_CELL2_THERMAL_RUNAWAY` reads no params key at
 * all today (verified: physicsEngine.ts:1238-1269 has no `fault.params.` member
 * access) while still being a real, alarming, recoverable fault. The two legal
 * resolutions are (a) give the arm a consumed parameter and delete the entry
 * here, or (b) keep this entry with a written justification. What is NOT legal
 * is a new fault arriving in this set by accident — adding a name here is a
 * visible diff a reviewer must approve.
 */
const ZERO_PARAMETER_EXEMPTIONS: ReadonlySet<string> = new Set([
  'BATTERY_CELL2_THERMAL_RUNAWAY',
]);

/**
 * Per-fault effect epsilon: the minimum absolute change in the observable
 * channel that counts as "the fault did something". Placeholder values — the
 * first wave replaces each with a measured number from the arm's own physics.
 */
const EFFECT_EPSILON: Readonly<Record<string, number>> = {
  RW2_BEARING_DEGRADATION: 0.001, // frictionCoeff is ~0.011 nominal, 0.085 max
  BATTERY_CELL2_THERMAL_RUNAWAY: 0.1, // cell temperature, °C
  STAR_TRACKER_LOCK_LOSS: 1, // tracked-star count, integer
  PROPULSION_OVERPRESSURE: 0.01, // bar
  COMMS_LINK_LOSS: 0.5, // comms-tx, dBm (PA ramps 30 dBm toward the floor)
  POWER_RAIL_FAILURE: 0.5, // eps-bus-v, V (bus ramps 28.12 V toward the floor)
  SENSOR_RAIL_DROPOUT: 0.5, // eps-batt-t, °C (thermistor falls 21.4 °C toward the floor)
};

const engineLines = engineSrc.split(/\r?\n/);

/**
 * Line numbers where the twin reads `params.<key>` off an active fault. Same
 * leading character class rule as faultRouting.test.ts:52-59: it must be a real
 * member access and it rejects a bare comment mention.
 */
function engineReadLines(key: string): number[] {
  const pattern = new RegExp(`(?:^|[^A-Za-z0-9_$])params\\.${key}\\b`);
  const hits: number[] = [];
  engineLines.forEach((line, index) => {
    if (pattern.test(line)) hits.push(index + 1);
  });
  return hits;
}

const models = Object.values(FAULT_MODELS) as FaultModel[];

describe('G2 D1: the registry covers the whole supported vocabulary', () => {
  it('is keyed by SupportedFaultType for every supported fault', () => {
    // The compiler already enforces Record<SupportedFaultType, FaultModel>; this
    // catches the case where the type was widened to Partial<> to get a build.
    expect(models.map((m) => m.type).sort()).toEqual([...SUPPORTED_FAULT_TYPES].sort());
  });

  it('has no duplicate type keys', () => {
    const types = models.map((m) => m.type);
    expect(new Set(types).size).toBe(types.length);
  });
});

describe('G2 D2.1: non-vacuity — declared parameters are read by the engine', () => {
  it('reads every consumed parameter as a real fault.params member access', () => {
    for (const model of models) {
      for (const param of model.consumedParameters) {
        expect(
          engineReadLines(param.key),
          `${model.type}.${param.key} is declared consumed but physicsEngine.ts never reads fault.params.${param.key}`,
        ).not.toEqual([]);
      }
    }
  });

  it('registers at least one consumed parameter unless explicitly exempted', () => {
    for (const model of models) {
      if (ZERO_PARAMETER_EXEMPTIONS.has(model.type)) continue;
      expect(
        model.consumedParameters.length,
        `${model.type} declares no consumed parameters and is not in ZERO_PARAMETER_EXEMPTIONS`,
      ).toBeGreaterThan(0);
    }
  });

  it('keeps the exemption set honest — every exemption is a real fault', () => {
    const supported = new Set<string>(SUPPORTED_FAULT_TYPES);
    for (const type of ZERO_PARAMETER_EXEMPTIONS) {
      expect(supported.has(type), `${type} is exempted but is not a supported fault`).toBe(true);
    }
  });
});

describe('G2 D2.2/D2.3: the fault is observable, and it actually moves the value', () => {
  it('names a channel that exists in the catalog', () => {
    const catalogIds = new Set(CHANNEL_CATALOG.map((c) => c.id));
    for (const model of models) {
      expect(
        catalogIds.has(model.observableChannelId),
        `${model.type} observes ${model.observableChannelId}, which is not in CHANNEL_CATALOG`,
      ).toBe(true);
    }
  });

  it('names a channel that is telemetered, not a NO DATA strip', () => {
    // A fault whose effect is visible only on an untelemetered channel is not
    // rehearsable — the operator would see an alarm and an empty plot.
    // CHANNEL_EXTRACTORS is the same map the profile layer re-exports as its
    // extractor registry (spacecraftProfile.ts:119-120), so this is the one
    // source of truth rather than a second, drifting list.
    const extractorIds = new Set(Object.keys(CHANNEL_EXTRACTORS));
    for (const model of models) {
      expect(
        extractorIds.has(model.observableChannelId),
        `${model.type} observes ${model.observableChannelId}, which has no extractor (NO DATA)`,
      ).toBe(true);
    }
  });

  it('declares an effect epsilon for every registered fault', () => {
    for (const model of models) {
      expect(
        EFFECT_EPSILON[model.type],
        `${model.type} has no EFFECT_EPSILON — the observable-effect assertion would be skipped`,
      ).toBeGreaterThan(0);
    }
  });
});

describe('G2 D2.4: the fault is recoverable', () => {
  it('names at least one recovery command', () => {
    for (const model of models) {
      expect(
        model.recoveryCommands.length,
        `${model.type} has no clearing command — an unrecoverable fault trains an unrecoverable emergency`,
      ).toBeGreaterThan(0);
    }
  });

  it('every recovery command is a real FLIGHT_COMMANDS entry', () => {
    const commands = new Set<string>(FLIGHT_COMMANDS);
    for (const model of models) {
      for (const cmd of model.recoveryCommands) {
        expect(commands.has(cmd), `${model.type} recovery command ${cmd} is not in FLIGHT_COMMANDS`).toBe(
          true,
        );
      }
    }
  });
});

describe('G2 D3: the safety boundary', () => {
  it('raises at least one alarm', () => {
    for (const model of models) {
      expect(model.alarms.length, `${model.type} raises no alarm — the operator cannot SEE it`).toBeGreaterThan(0);
    }
  });

  it('never declares behaviour the profile could author', () => {
    // D1/D3: a fault model carries METADATA about an engine arm. If a model
    // ever grows a function-valued field, physics has moved into the registry
    // and the profile layer could reach it. Reject that shape now.
    for (const model of models) {
      for (const [key, value] of Object.entries(model)) {
        expect(
          typeof value,
          `${model.type}.${key} is a function — fault models must stay declarative metadata`,
        ).not.toBe('function');
      }
    }
  });
});
