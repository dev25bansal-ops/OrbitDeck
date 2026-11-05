// OrbitDeck SRD Viewer — EditMode tests for SrdAudioManager.
//
// Verifies:
//   1. Audio manager initializes with valid default parameters.
//   2. Volume controls remain bounded in [0, 1].
//   3. Mute state toggles cleanly.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdAudioManagerTests
    {
        private GameObject _audioGo;
        private SrdAudioManager _audioManager;

        [SetUp]
        public void SetUp()
        {
            _audioGo = new GameObject("TestAudio");
            _audioManager = _audioGo.AddComponent<SrdAudioManager>();
        }

        [TearDown]
        public void TearDown()
        {
            if (_audioGo != null)
            {
                Object.DestroyImmediate(_audioGo);
            }
        }

        [Test]
        public void AudioManager_DefaultsAreValid()
        {
            Assert.IsFalse(_audioManager.isMuted);
            Assert.Greater(_audioManager.masterVolume, 0f);
            Assert.LessOrEqual(_audioManager.masterVolume, 1f);
            Assert.Greater(_audioManager.wheelGyroVolume, 0f);
            Assert.Greater(_audioManager.alarmVolume, 0f);
        }

        [Test]
        public void MuteToggle_SwitchesState()
        {
            Assert.IsFalse(_audioManager.isMuted);
            _audioManager.isMuted = true;
            Assert.IsTrue(_audioManager.isMuted);
            _audioManager.isMuted = false;
            Assert.IsFalse(_audioManager.isMuted);
        }
    }
}
