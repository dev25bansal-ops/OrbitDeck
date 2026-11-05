// OrbitDeck SRD Viewer — EditMode tests for SrdTelemetryReplayRecorder.
//
// These tests exercise actual replay semantics:
//   - Ring buffer is O(1), chronological, and evicts exactly the oldest frame.
//   - Scrubbing is one frame per call and clamps at each edge.
//   - New live frames are recorded while replay is active without replacing the
//     operator's pinned historical view.
//   - Ring wrap preserves the selected frame until it is actually evicted.
//   - Renderer ownership is acquired on replay entry and released on exit.
//   - Resizing the buffer while replay is active keeps indices valid.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdTelemetryReplayRecorderTests
    {
        private GameObject _rigGo;
        private SrdSatelliteRenderer _renderer;
        private SrdTelemetryReplayRecorder _recorder;

        [SetUp]
        public void SetUp()
        {
            _rigGo = new GameObject("TestRig");
            _renderer = _rigGo.AddComponent<SrdSatelliteRenderer>();
            _recorder = _rigGo.AddComponent<SrdTelemetryReplayRecorder>();
        }

        [TearDown]
        public void TearDown()
        {
            if (_rigGo != null) Object.DestroyImmediate(_rigGo);
        }

        [Test]
        public void RingBuffer_PreservesChronologicalOrderAndOverwritesOldest()
        {
            var ring = new SrdReplayRingBuffer<int>(3);
            Assert.IsFalse(ring.Add(10));
            Assert.IsFalse(ring.Add(20));
            Assert.IsFalse(ring.Add(30));
            Assert.IsTrue(ring.IsFull);
            Assert.IsTrue(ring.Add(40), "fourth write must report eviction");

            Assert.AreEqual(3, ring.Count);
            Assert.AreEqual(20, ring.Get(0), "oldest item (10) should have been evicted");
            Assert.AreEqual(30, ring.Get(1));
            Assert.AreEqual(40, ring.Get(2), "newest item should be last chronologically");

            ring.Add(50);
            Assert.AreEqual(30, ring.Get(0));
            Assert.AreEqual(40, ring.Get(1));
            Assert.AreEqual(50, ring.Get(2));
            Assert.Throws<System.ArgumentOutOfRangeException>(() => ring.Get(-1));
            Assert.Throws<System.ArgumentOutOfRangeException>(() => ring.Get(ring.Count));
        }

        [Test]
        public void RingBuffer_ClearResetsHeadAndCount()
        {
            var ring = new SrdReplayRingBuffer<int>(2);
            ring.Add(1);
            ring.Add(2);
            ring.Add(3); // head has wrapped
            ring.Clear();
            Assert.AreEqual(0, ring.Count);
            Assert.IsFalse(ring.IsFull);
            ring.Add(99);
            Assert.AreEqual(99, ring.Get(0));
        }

        [Test]
        public void Recorder_InitialStateIsLiveAndEmpty()
        {
            Assert.IsFalse(_recorder.IsReplayActive);
            Assert.IsFalse(_recorder.IsPlaying);
            Assert.AreEqual(0, _recorder.RecordedFramesCount);
            Assert.GreaterOrEqual(_recorder.maxBufferFrames, 1000);
        }

        [Test]
        public void EmptyHistory_CannotEnterReplay()
        {
            Assert.IsFalse(_recorder.ToggleReplayMode());
            Assert.IsFalse(_recorder.IsReplayActive);
            Assert.IsNull(_renderer.ExternalStateOverride);
        }

        [Test]
        public void ReplayScrub_UsesChronologicalFrameAndClampsAtEdges()
        {
            _recorder.RecordFrame(Frame(1));
            _recorder.RecordFrame(Frame(2));
            _recorder.RecordFrame(Frame(3));

            Assert.IsTrue(_recorder.ToggleReplayMode());
            Assert.AreEqual(2, _recorder.CurrentCursorIndex);
            Assert.AreEqual(3f, _renderer.ExternalStateOverride.altitudeKm);

            Assert.IsTrue(_recorder.ScrubBy(-1));
            Assert.AreEqual(1, _recorder.CurrentCursorIndex);
            Assert.AreEqual(2f, _renderer.ExternalStateOverride.altitudeKm);

            Assert.IsTrue(_recorder.ScrubBy(-1));
            Assert.AreEqual(0, _recorder.CurrentCursorIndex);
            Assert.AreEqual(1f, _renderer.ExternalStateOverride.altitudeKm);
            Assert.IsFalse(_recorder.ScrubBy(-1), "already at oldest frame; cursor must clamp");

            Assert.IsTrue(_recorder.ScrubBy(+1));
            Assert.AreEqual(2f, _renderer.ExternalStateOverride.altitudeKm);
            Assert.IsTrue(_recorder.ScrubBy(+100));
            Assert.AreEqual(2, _recorder.CurrentCursorIndex);
            Assert.AreEqual(3f, _renderer.ExternalStateOverride.altitudeKm);
            Assert.IsFalse(_recorder.ScrubBy(+1), "already at newest frame; cursor must clamp");
        }

        [Test]
        public void LiveFramesContinueRecordingWhileReplayCursorIsPinned()
        {
            _recorder.maxBufferFrames = 4;
            _recorder.RecordFrame(Frame(1));
            _recorder.RecordFrame(Frame(2));
            _recorder.RecordFrame(Frame(3));
            _recorder.RecordFrame(Frame(4));

            Assert.IsTrue(_recorder.ToggleReplayMode()); // cursor at frame 4
            Assert.IsTrue(_recorder.ScrubBy(-2));        // pin frame 2
            Assert.AreEqual(2f, _renderer.ExternalStateOverride.altitudeKm);

            // A new live frame arrives. It is recorded, but must not jump the
            // cursor to newest or overwrite the frame currently displayed.
            _recorder.RecordFrame(Frame(5));
            Assert.AreEqual(4, _recorder.RecordedFramesCount);
            Assert.AreEqual(0, _recorder.CurrentCursorIndex); // buffer now [2,3,4,5]
            Assert.AreEqual(2f, _renderer.ExternalStateOverride.altitudeKm);
        }

        [Test]
        public void RingOverflowWhileReplayPinned_EvictsAndClampsToNewOldest()
        {
            _recorder.maxBufferFrames = 3;
            _recorder.RecordFrame(Frame(1));
            _recorder.RecordFrame(Frame(2));
            _recorder.RecordFrame(Frame(3));
            _recorder.ToggleReplayMode();
            _recorder.ScrubBy(-2); // pin frame 1, oldest
            Assert.AreEqual(1f, _renderer.ExternalStateOverride.altitudeKm);

            _recorder.RecordFrame(Frame(4)); // evicts pinned frame 1 -> clamp to new oldest (2)
            Assert.AreEqual(3, _recorder.RecordedFramesCount);
            Assert.AreEqual(0, _recorder.CurrentCursorIndex);
            Assert.AreEqual(2f, _renderer.ExternalStateOverride.altitudeKm,
                "when the pinned frame is evicted, renderer must move to the new oldest frame");

            _recorder.RecordFrame(Frame(5)); // frame 2 is evicted -> clamp to new oldest (3)
            Assert.AreEqual(0, _recorder.CurrentCursorIndex);
            Assert.AreEqual(3f, _renderer.ExternalStateOverride.altitudeKm,
                "each subsequent eviction must refresh the displayed replay frame");
        }

        [Test]
        public void CapacityResizeWhileReplayActive_KeepsCursorValidAndViewPinned()
        {
            for (int i = 1; i <= 5; i++) _recorder.RecordFrame(Frame(i));
            _recorder.ToggleReplayMode();
            _recorder.ScrubBy(-3); // pin frame 2
            Assert.AreEqual(2f, _renderer.ExternalStateOverride.altitudeKm);

            _recorder.maxBufferFrames = 2;
            _recorder.RecordFrame(Frame(6)); // resize retains [4,5], append evicts 4 -> [5,6]

            Assert.AreEqual(2, _recorder.RecordedFramesCount);
            Assert.AreEqual(0, _recorder.CurrentCursorIndex, "pinned frame was evicted; cursor clamps to oldest retained frame");
            Assert.AreEqual(5f, _recorder.CurrentReplayFrame.altitudeKm);
            Assert.AreEqual(5f, _renderer.ExternalStateOverride.altitudeKm,
                "renderer must show the retained frame after a capacity resize evicts the pinned frame");
        }

        [Test]
        public void ExitReplay_ReleasesRendererOwnershipToLiveState()
        {
            _recorder.RecordFrame(Frame(1));
            _recorder.RecordFrame(Frame(2));
            Assert.IsTrue(_recorder.ToggleReplayMode());
            Assert.IsTrue(_renderer.IsExternalStateOverrideActive);

            Assert.IsTrue(_recorder.ToggleReplayMode());
            Assert.IsFalse(_renderer.IsExternalStateOverrideActive);
            Assert.IsNull(_renderer.ExternalStateOverride);
        }

        [Test]
        public void StopReplayAndReleaseRenderer_ReleasesOwnershipIdempotently()
        {
            _recorder.RecordFrame(Frame(1));
            Assert.IsTrue(_recorder.ToggleReplayMode());
            Assert.IsTrue(_renderer.IsExternalStateOverrideActive);

            // This is the same cleanup path OnDisable/OnDestroy use, exposed so
            // scene transitions and UI can release replay ownership explicitly.
            _recorder.StopReplayAndReleaseRenderer();
            Assert.IsFalse(_recorder.IsReplayActive);
            Assert.IsFalse(_recorder.IsPlaying);
            Assert.IsFalse(_renderer.IsExternalStateOverrideActive);
            Assert.IsNull(_renderer.ExternalStateOverride);

            _recorder.StopReplayAndReleaseRenderer(); // idempotent
            Assert.IsFalse(_renderer.IsExternalStateOverrideActive);
        }

        private static RdwState Frame(float altitudeKm)
            => new RdwState { altitudeKm = altitudeKm, missionTimeSeconds = altitudeKm * 2f };
    }
}
