# Training anomaly detectors on your own telemetry

## Why this matters to you

A small team rarely has labelled anomalies. You have nominal telemetry by the megabyte and a handful of events you care about. IsolationForest is a sensible fit for that asymmetry — it learns what normal looks like and flags departures — and OrbitDeck ships a working browser-served detector pipeline you can copy rather than build.

This section is the pipeline as it exists, and where it stops being useful for your mission.

## What you need

- `tools/` — the offline training and export tooling.
- `src/web/src/data/mlTrainedModelsMetadata.json` — the record of what the shipped models were trained on and how they scored.
- `src/web/src/services/mlAnomalyDetectorService.ts` — the in-browser serving path.
- Your own telemetry, in a shape the training tooling can read.

## The pipeline

1. **Train offline.** An IsolationForest is trained outside the browser on labelled segments. The shipped detectors were trained on NASA Telemanom channels and ESA OPSSAT-AD segments.
2. **Export to ONNX.** The trained model is serialised to ONNX.
3. **Serve in the browser.** `onnxruntime-web` loads the ONNX model and runs inference client-side; the model metadata records the evaluation against the labelled test split.

## Step by step

1. **Start from your nominal data, not your anomalies.** IsolationForest needs a good picture of normal operation; a few labelled anomalies are for evaluation, not training.

2. **Use the shipped metadata as a template for honesty.** The metadata file records what the model was trained on and how it scored on the labelled test split. Copy that discipline: record your corpus, your split, and your evaluation numbers next to the model.

3. **Export and wire the model.** The serving path expects the ONNX file at the URL the service fetches; follow the shipped convention rather than inventing one.

4. **Evaluate on data the model has not seen.** The shipped metadata's evaluation is the standard to match. A number measured on training data is not an evaluation.

5. **Treat the output as a signal, not a verdict.** The detector raises a flag; the operator decides. That is the same posture the console takes with alarms.

## Honest limits

**IsolationForest on a small labelled corpus is a weak evaluator.** If you have three labelled anomalies, you cannot measure a false-positive rate meaningfully, and the metadata will say so if you record it honestly.

**The shipped detectors were trained on public research datasets, not on your spacecraft.** Their fine-tuning and evaluation tell you the pipeline works, not that the model is right for your bus.

**Federated rounds are not formal differential privacy.** If you are tempted to pool learning across partner teams, understand first that the room-scoped federated path uses privacy-noised weight deltas with no differential-privacy budget accounting. It is not a DP guarantee and should not be described as one.

**Drift is not handled for you.** A model trained on last year's nominal will silently score this year's nominal as anomalous if the bus changes — new payload, new thermal environment, new operational mode. Retraining is your responsibility.

**The browser is not a training environment.** Training happens offline; the browser serves inference. There is no path to retrain in the console.

## Worked example: a detector for your housekeeping channels

Collect a month of nominal housekeeping — bus voltage, battery temperature, wheel speeds, attitude rates — and split it into a training set and a held-out evaluation set. Train an IsolationForest on the training set, export to ONNX, and follow the shipped metadata format to record: the corpus, the split, the number of trees, and the evaluation result on the held-out set.

Then run the detector against a segment containing a known event — a wheel degradation, say — and check that it flags before the console's own alarm threshold does. If it flags after, the detector is slower than a simple limit and adds nothing; if it flags before, you have a lead indicator worth keeping. That comparison, recorded in the metadata, is a far more useful evaluation than an abstract accuracy number.