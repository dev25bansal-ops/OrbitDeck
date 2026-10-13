/**
 * W68 — `data/mlTrainedModelsMetadata.json`: generated-artifact integrity.
 *
 * This JSON is GENERATED — `src/models/ml/train_on_real_data.py` writes it
 * (META_OUT), W67 made the ONNX sync atomic, and the digest chain
 * (`onnx.deployedDigests`, pinned by tests/unit/onnxDeployedDigests.test.ts)
 * covers the .onnx BYTES only. Nothing in the web suite checked the JSON's
 * OWN structure: a retrain that emitted a truncated feature array, a
 * non-finite scaler entry, a threshold of 1.4, or a dropped subsystem key
 * would compile clean (JSON imports are structural, not validated) and
 * surface only as a NaN strip, a silently-skipped detector, or a rendered
 * "NaN%" in the ML monitor.
 *
 * The in-scope consumers read it with `as any` / `any` casts
 * (`mlAnomalyDetectorService.ts` `subsystemConfig`, `MLAnomalyMonitorModal.tsx`
 * `modelCatalog` table), so TypeScript cannot catch any of that either.
 *
 * Every assertion here is on EXECUTED values from the parsed JSON — no
 * source scan, nothing to match vacuously. House style: plain assertions,
 * no DOM, no mocks, no node: imports (this file compiles under BOTH web
 * tsconfigs; see the ?raw note in geoDataIntegrity.test.ts for why).
 */
import { describe, expect, it } from 'vitest';
import mlMetadata from './mlTrainedModelsMetadata.json';

type AnyJson = null | boolean | number | string | AnyJson[] | { [key: string]: AnyJson };

/**
 * The three top-level blocks the document is built around. Cast to a minimal
 * STRUCTURAL interface (not the bare `AnyJson` union) so `meta.metadata` /
 * `meta.subsystems` / `meta.onnx` and `Object.keys(meta)` typecheck under
 * `tsc --noEmit -p tsconfig.app.json` — the imported JSON module otherwise
 * resolves to the loose `AnyJson` union (which admits null/primitives), and
 * neither property access nor `Object.keys` is legal on that. The three fields
 * stay `AnyJson`-typed so the `asRecord`/`asArray`/`asString` helpers below keep
 * consuming them unchanged; every runtime assertion is exactly as before.
 */
// NOTE: a `type` alias of an object-literal type — NOT an `interface` — so it
// carries the implicit index signature `AnyJson`'s object branch
// (`{ [key: string]: AnyJson }`) requires; the whole-document finiteness walk
// below takes `AnyJson`, and an interface would not be assignable to it.
type MlMetadata = {
  metadata: AnyJson;
  subsystems: AnyJson;
  onnx: AnyJson;
};

const meta = mlMetadata as unknown as MlMetadata;

/** The four trained detector subsystems — the roster the ONNX worker and the
 *  monitor table are built around. If a retrain dropped or renamed one, every
 *  "for each subsystem" loop below must fail here, not iterate three rows. */
const SUBSYSTEMS = ['ADCS', 'POWER_EPS', 'THERMAL', 'SENSOR_SOLAR'] as const;

/** Padded feature-vector width — models/ml/train_on_real_data.py MAX_FEATURES = 26. */
const FEATURE_DIM = 26;

const asRecord = (v: AnyJson, what: string): { [key: string]: AnyJson } => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) {
    throw new Error(`scan broken: ${what} is not an object`);
  }
  return v as { [key: string]: AnyJson };
};

const asArray = (v: AnyJson, what: string): AnyJson[] => {
  if (!Array.isArray(v)) throw new Error(`scan broken: ${what} is not an array`);
  return v;
};

const asString = (v: AnyJson, what: string): string => {
  if (typeof v !== 'string' || v.length === 0) throw new Error(`scan broken: ${what} is not a non-empty string`);
  return v;
};

const inUnitInterval = (v: number): boolean => Number.isFinite(v) && v >= 0 && v <= 1;

describe('mlTrainedModelsMetadata.json — top-level shape', () => {
  it('exactly the three documented top-level blocks are present (nothing silently dropped)', () => {
    // The static import above is typed non-null; this is the RUNTIME guard for
    // the (theoretically) degenerate case of a corrupt/empty generated file.
    expect(meta, 'mlTrainedModelsMetadata.json import resolved to a non-null object').not.toBeNull();
    expect(Object.keys(meta).sort()).toEqual(['metadata', 'onnx', 'subsystems']);
  });

  it('the provenance block carries non-empty strings for every claim it makes', () => {
    const md = asRecord(meta.metadata, 'metadata');
    expect(asString(md.trainingSource, 'metadata.trainingSource')).toBeTruthy();
    expect(asString(md.algorithm, 'metadata.algorithm')).toBeTruthy();
    expect(asString(md.retrainedOn, 'metadata.retrainedOn')).toMatch(/^\d{4}-\d{2}-\d{2}/);
    expect(asString(md.validationStandard, 'metadata.validationStandard')).toBeTruthy();
    expect(asString(md.featureVector, 'metadata.featureVector')).toBeTruthy();
    const unmapped = asArray(md.labeledChannelsUnmappedToDetectors, 'metadata.labeledChannelsUnmappedToDetectors');
    for (const ch of unmapped) asString(ch, 'labeledChannelsUnmappedToDetectors entry');
  });

  it('subsystems and onnx both cover exactly the four detector subsystems', () => {
    expect(Object.keys(asRecord(meta.subsystems, 'subsystems')).sort()).toEqual([...SUBSYSTEMS].sort());
    const onnx = asRecord(meta.onnx, 'onnx');
    expect(Object.keys(onnx).filter((k) => k !== 'deployedDigests').sort()).toEqual([...SUBSYSTEMS].sort());
  });
});

describe('mlTrainedModelsMetadata.json — whole-document numeric finiteness', () => {
  it('contains NO non-finite number anywhere (a retrain NaN would land here)', () => {
    let numbers = 0;
    const walk = (v: AnyJson, path: string): void => {
      if (v === null) return;
      if (typeof v === 'number') {
        numbers += 1;
        expect(Number.isFinite(v), `${path} = ${v} (not finite)`).toBe(true);
        return;
      }
      if (typeof v === 'object') {
        if (Array.isArray(v)) {
          v.forEach((x, i) => walk(x, `${path}[${i}]`));
        } else {
          for (const k of Object.keys(v)) walk((v as { [key: string]: AnyJson })[k], `${path}.${k}`);
        }
      }
    };
    walk(meta, '$');
    // Non-zero, so the walk above cannot pass by examining nothing. The shipped
    // document carries the 4×26×4 scaler/feature arrays alone (> 400 numbers).
    expect(numbers).toBeGreaterThan(400);
  });
});

describe('mlTrainedModelsMetadata.json — per-subsystem feature arrays', () => {
  for (const sub of SUBSYSTEMS) {
    const s = asRecord(asRecord(meta.subsystems, 'subsystems')[sub], `subsystems.${sub}`);

    it(`${sub}: all four feature arrays have the padded dimension ${FEATURE_DIM}`, () => {
      expect(s.featuresCount).toBe(FEATURE_DIM);
      for (const key of ['scaler_mean', 'scaler_scale', 'featureMeans', 'featureScales'] as const) {
        const arr = asArray(s[key], `subsystems.${sub}.${key}`);
        expect(arr.length, `${sub}.${key} has ${arr.length} entries, expected ${FEATURE_DIM}`).toBe(FEATURE_DIM);
        arr.forEach((v, i) =>
          expect(typeof v === 'number' && Number.isFinite(v), `${sub}.${key}[${i}] = ${String(v)}`).toBe(true),
        );
      }
    });

    it(`${sub}: scaler_* and feature* are the SAME constants (two keys, one value — a split would double-seed)`, () => {
      // The training script writes the StandardScaler constants under two names
      // (scikit name + web name). They must be byte-equal; a partial retrain
      // that updated one and not the other would normalize with stale stats.
      expect(JSON.stringify(s.scaler_mean)).toBe(JSON.stringify(s.featureMeans));
      expect(JSON.stringify(s.scaler_scale)).toBe(JSON.stringify(s.featureScales));
      // And the scale side must be strictly positive per dimension — a zero
      // scale is the NaN-on-normalize case (x - mean) / 0 the service guards
      // against by treating std 0 as missing.
      asArray(s.scaler_scale, `${sub}.scaler_scale`).forEach((v, i) =>
        expect((v as number) > 0, `${sub}.scaler_scale[${i}] must be > 0`).toBe(true),
      );
    });

    it(`${sub}: trainingSamples / threshold / modelType are sane`, () => {
      expect(typeof s.trainingSamples === 'number' && Number.isInteger(s.trainingSamples) && s.trainingSamples > 0,
        `${sub}.trainingSamples = ${String(s.trainingSamples)}`).toBe(true);
      expect(inUnitInterval(s.threshold as number), `${sub}.threshold = ${String(s.threshold)} must be in [0, 1]`).toBe(true);
      expect(asString(s.modelType, `${sub}.modelType`)).toBeTruthy();
      // The web path the worker fetches: /models/onnx/detector_<lower>.onnx
      const onnxPath = asString(s.onnxPath, `${sub}.onnxPath`);
      expect(onnxPath).toBe(`/models/onnx/detector_${sub.toLowerCase()}.onnx`);
    });

    it(`${sub}: the evaluation block is internally consistent`, () => {
      const ev = asRecord(s.evaluation, `subsystems.${sub}.evaluation`);
      expect(asString(ev.computedAt, `${sub}.evaluation.computedAt`)).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
      );
      expect(inUnitInterval(ev.thresholdUsed as number), `${sub} thresholdUsed = ${String(ev.thresholdUsed)}`).toBe(true);

      const pt = asRecord(ev.pointLevel, `${sub}.evaluation.pointLevel`);
      for (const k of ['precision', 'recall', 'f1'] as const) {
        expect(inUnitInterval(pt[k] as number), `${sub} pointLevel.${k} = ${String(pt[k])}`).toBe(true);
      }
      expect(Number.isInteger(pt.totalPoints) && (pt.totalPoints as number) > 0,
        `${sub} pointLevel.totalPoints = ${String(pt.totalPoints)}`).toBe(true);

      const evt = asRecord(ev.eventLevel, `${sub}.evaluation.eventLevel`);
      const labeled = evt.labeledEvents as number;
      const detected = evt.labeledEventsDetected as number;
      expect(Number.isInteger(labeled) && labeled > 0, `${sub} eventLevel.labeledEvents = ${labeled}`).toBe(true);
      expect(Number.isInteger(detected) && detected >= 0 && detected <= labeled,
        `${sub} detected ${detected} of ${labeled} labeled events`).toBe(true);
      expect(inUnitInterval(evt.recall as number), `${sub} eventLevel.recall = ${String(evt.recall)}`).toBe(true);

      const perChannel = asRecord(ev.perChannel, `${sub}.evaluation.perChannel`);
      const channels = Object.keys(perChannel);
      expect(channels.length, `${sub} has no per-channel rows`).toBeGreaterThan(0);
      for (const ch of channels) {
        const row = asRecord(perChannel[ch], `${sub}.perChannel.${ch}`);
        expect(inUnitInterval(row.precision as number), `${sub}.${ch} precision`).toBe(true);
        expect(inUnitInterval(row.recall as number), `${sub}.${ch} recall`).toBe(true);
        expect(inUnitInterval(row.f1 as number), `${sub}.${ch} f1`).toBe(true);
        expect(inUnitInterval(row.prAuc as number), `${sub}.${ch} prAuc`).toBe(true);
        expect(Number.isInteger(row.numValues) && (row.numValues as number) > 0,
          `${sub}.${ch} numValues`).toBe(true);
        const events = asArray(row.labeledEvents, `${sub}.${ch}.labeledEvents`);
        expect(events.length).toBeGreaterThan(0);
        for (const e of events) {
          const pair = asArray(e, `${sub}.${ch} labeled event`);
          expect(pair.length).toBe(2);
          expect(Number.isInteger(pair[0]) && Number.isInteger(pair[1]) && (pair[1] as number) > (pair[0] as number),
            `${sub}.${ch} labeled event ${JSON.stringify(pair)} must be an integer [start, end] window`).toBe(true);
        }
      }
    });
  }
});

describe('mlTrainedModelsMetadata.json — onnx evidence chain', () => {
  const onnx = asRecord(meta.onnx, 'onnx');

  for (const sub of SUBSYSTEMS) {
    const o = asRecord(onnx[sub], `onnx.${sub}`);
    it(`${sub}: parity record is complete and passing`, () => {
      expect(asString(o.path, `onnx.${sub}.path`)).toMatch(/detector_.*\.onnx$/);
      expect(Number.isInteger(o.sizeKb) && (o.sizeKb as number) > 0, `onnx.${sub}.sizeKb`).toBe(true);
      const outputs = asArray(o.outputs, `onnx.${sub}.outputs`);
      expect(outputs.length).toBeGreaterThan(0);
      for (const out of outputs) asString(out, `onnx.${sub}.outputs entry`);
      expect(o.parityPass, `onnx.${sub}.parityPass must be true`).toBe(true);
      expect(Number.isFinite(o.parityMaxAbsDiff) && (o.parityMaxAbsDiff as number) >= 0,
        `onnx.${sub}.parityMaxAbsDiff`).toBe(true);
      expect(Number.isInteger(o.paritySamples) && (o.paritySamples as number) > 0,
        `onnx.${sub}.paritySamples`).toBe(true);
      expect(inUnitInterval(o.parityTolerance as number), `onnx.${sub}.parityTolerance`).toBe(true);
      expect(Number.isFinite(o.parityMaxAbsDiff) && (o.parityMaxAbsDiff as number) <= (o.parityTolerance as number),
        `onnx.${sub} parityMaxAbsDiff exceeds its own tolerance`).toBe(true);
      expect(asString(o.parityScoreTransform, `onnx.${sub}.parityScoreTransform`)).toBeTruthy();
    });
  }

  it('deployedDigests records one {file, bytes, sha256} entry per subsystem (the gate the sync script re-checks)', () => {
    const dig = asRecord(onnx.deployedDigests, 'onnx.deployedDigests');
    expect(asString(dig.computedAtSync, 'deployedDigests.computedAtSync')).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
    );
    const files = asRecord(dig.files, 'deployedDigests.files');
    for (const sub of SUBSYSTEMS) {
      const rec = asRecord(files[sub], `deployedDigests.files.${sub}`);
      expect(rec.file).toBe(`detector_${sub.toLowerCase()}.onnx`);
      expect(Number.isInteger(rec.bytes) && (rec.bytes as number) > 0, `deployedDigests.${sub}.bytes`).toBe(true);
      expect(String(rec.sha256)).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
