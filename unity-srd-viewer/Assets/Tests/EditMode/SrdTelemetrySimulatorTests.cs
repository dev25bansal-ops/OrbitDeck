// OrbitDeck SRD Viewer — EditMode tests for SrdTelemetrySimulator.
//
// Verifies:
//   1. Telemetry simulator initializes with nominal telemetry state.
//   2. Fault states toggle correctly via public API.
//   3. Clear all faults returns simulator to nominal baseline.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdTelemetrySimulatorTests
    {
        private GameObject _rigGo;
        private SrdSatelliteRenderer _renderer;
        private SrdTelemetrySimulator _simulator;

        [SetUp]
        public void SetUp()
        {
            _rigGo = new GameObject("TestRig");
            _renderer = _rigGo.AddComponent<SrdSatelliteRenderer>();
            _simulator = _rigGo.AddComponent<SrdTelemetrySimulator>();
        }

        [TearDown]
        public void TearDown()
        {
            if (_rigGo != null)
            {
                Object.DestroyImmediate(_rigGo);
            }
        }

        [Test]
        public void Simulator_InitialState_IsNominal()
        {
            Assert.IsTrue(_simulator.isSimulationActive);
            Assert.IsFalse(_simulator.faultRw2Bearing);
            Assert.IsFalse(_simulator.faultStarTracker);
            Assert.IsFalse(_simulator.faultEclipse);
            Assert.IsFalse(_simulator.activeRw4Spare);
        }

        [Test]
        public void FaultToggles_SwitchIndependently()
        {
            _simulator.faultRw2Bearing = true;
            Assert.IsTrue(_simulator.faultRw2Bearing);
            Assert.IsFalse(_simulator.faultStarTracker);

            _simulator.faultStarTracker = true;
            Assert.IsTrue(_simulator.faultStarTracker);

            _simulator.activeRw4Spare = true;
            Assert.IsTrue(_simulator.activeRw4Spare);
        }

        [Test]
        public void DemoArbitration_FreshLiveYieldsUnlessForceDemoIsEnabled()
        {
            Assert.IsTrue(SrdTelemetrySimulator.ShouldYieldToLive(true, true, false),
                "fresh live telemetry should suppress automatic demo mode");
            Assert.IsFalse(SrdTelemetrySimulator.ShouldYieldToLive(true, true, true),
                "[D] force-demo override must bypass a healthy live stream");
            Assert.IsFalse(SrdTelemetrySimulator.ShouldYieldToLive(false, true, false),
                "stale/missing live telemetry must allow offline fallback");
            Assert.IsFalse(SrdTelemetrySimulator.ShouldYieldToLive(true, false, false),
                "when automatic live preference is disabled, simulator should not yield");
        }

        [Test]
        public void DemoFrames_AreRecordedAndCanBeReplayedInChronologicalOrder()
        {
            var replay = _rigGo.AddComponent<SrdTelemetryReplayRecorder>();
            _simulator.RecordAndDisplaySyntheticState(new RdwState { altitudeKm = 101f, missionTimeSeconds = 202f });
            _simulator.RecordAndDisplaySyntheticState(new RdwState { altitudeKm = 303f, missionTimeSeconds = 606f });

            Assert.AreEqual(2, replay.RecordedFramesCount,
                "offline simulator frames must enter replay history via the production ingestion path");
            Assert.AreEqual(303f, _renderer.CurrentDisplayedState.altitudeKm,
                "latest simulated frame should render while in live/demo mode");

            Assert.IsTrue(replay.ToggleReplayMode());
            Assert.AreEqual(303f, _renderer.CurrentDisplayedState.altitudeKm);
            Assert.IsTrue(replay.ScrubBy(-1));
            Assert.AreEqual(101f, _renderer.CurrentDisplayedState.altitudeKm,
                "replay scrub must display the earlier simulated frame");
        }

        [Test]
        public void ClearAllFaults_ResetsFlagsAndAccumulatedPhysicsToNominal()
        {
            // Inject every fault and move the internal dynamics off nominal.
            _simulator.faultRw2Bearing = true;
            _simulator.faultStarTracker = true;
            _simulator.faultEclipse = true;
            _simulator.activeRw4Spare = true;

            _simulator.ClearAllFaults();

            Assert.IsFalse(_simulator.faultRw2Bearing);
            Assert.IsFalse(_simulator.faultStarTracker);
            Assert.IsFalse(_simulator.faultEclipse);
            Assert.IsFalse(_simulator.activeRw4Spare);
            Assert.AreEqual(0.011f, _simulator.Rw2Friction, 1e-6f, "RW-2 friction must reset to the nominal bearing coefficient");
            Assert.AreEqual(24.5f, _simulator.Rw2TemperatureC, 1e-4f, "RW-2 temperature must reset to nominal");
            Assert.AreEqual(18.2f, _simulator.RadiatorTemperatureC, 1e-4f, "radiator temperature must reset to nominal");
        }

        // Regression guard for the 2026-10-18 clock-domain bug:
        // LastStateArrivedAtUtc is UTC EPOCH milliseconds (~1.7e12), NOT
        // Unity Time.time (uptime seconds). The previous code subtracted one
        // from the other, yielding a huge negative age and treating stale live
        // telemetry as fresh forever. All test timestamps below are epoch-ms.
        private const double T0 = 1_797_000_000_000.0;
        private const double MAX_AGE = 2000.0;

        [Test]
        public void LiveStateFresh_RecentFrameWithinWindow()
        {
            var state = new RdwState { timestamp = 123 };
            Assert.IsTrue(SrdTelemetrySimulator.IsLiveStateFresh(state, T0 - 1000.0, T0, MAX_AGE));
            Assert.IsTrue(SrdTelemetrySimulator.IsLiveStateFresh(state, T0 - 2000.0, T0, MAX_AGE),
                "exact max-age boundary is still fresh");
        }

        [Test]
        public void LiveStateStale_OlderThanWindowActivatesFallback()
        {
            var state = new RdwState { timestamp = 123 };
            Assert.IsFalse(SrdTelemetrySimulator.IsLiveStateFresh(state, T0 - 2001.0, T0, MAX_AGE),
                "stale gateway frame (>2s) must allow the offline simulator to take over");
            Assert.IsFalse(SrdTelemetrySimulator.IsLiveStateFresh(state, T0 - 60_000.0, T0, MAX_AGE),
                "60s-old frame must not suppress demo mode");
        }

        [Test]
        public void LiveStateFresh_MissingFutureAndInvalidTimestampsAreRejected()
        {
            var state = new RdwState { timestamp = 123 };
            Assert.IsFalse(SrdTelemetrySimulator.IsLiveStateFresh(null, T0, T0, MAX_AGE),
                "no snapshot means no live connection");
            Assert.IsFalse(SrdTelemetrySimulator.IsLiveStateFresh(state, T0 + 1.0, T0, MAX_AGE),
                "future arrival (clock skew) must not suppress the simulator");
            Assert.IsFalse(SrdTelemetrySimulator.IsLiveStateFresh(state, double.NaN, T0, MAX_AGE));
            Assert.IsFalse(SrdTelemetrySimulator.IsLiveStateFresh(state, T0, double.PositiveInfinity, MAX_AGE));
        }
    }
}
