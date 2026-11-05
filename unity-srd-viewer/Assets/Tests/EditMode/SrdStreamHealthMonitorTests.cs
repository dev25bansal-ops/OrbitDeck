// OrbitDeck SRD Viewer — EditMode tests for SrdStreamHealthMonitor.
//
// The health classification is a pure static method (ClassifyHealth) so it is
// fully verifiable in EditMode — no MonoBehaviour frame loop required. These
// tests pin the LIVE / DEGRADED / DROPPED decision boundaries that a deployment
// operator relies on to trust the 10 Hz stream.

using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdStreamHealthMonitorTests
    {
        // Default thresholds from the component: live>=8Hz, degraded>=2Hz, maxStale 2s.
        private const float LIVE_MIN = 8.0f;
        private const float DEGRADED_MIN = 2.0f;
        private const float MAX_STALE = 2.0f;

        private static SrdStreamHealth Classify(float hz, float stale)
            => SrdStreamHealthMonitor.ClassifyHealth(hz, stale, LIVE_MIN, DEGRADED_MIN, MAX_STALE);

        [Test]
        public void Classification_Healthy10HzIsLive()
        {
            Assert.AreEqual(SrdStreamHealth.Live, Classify(10.0f, 0.1f));
            Assert.AreEqual(SrdStreamHealth.Live, Classify(9.5f, 1.0f));
            Assert.AreEqual(SrdStreamHealth.Live, Classify(8.0f, 0f));   // boundary: exactly live min
        }

        [Test]
        public void Classification_LowRateIsDegraded()
        {
            // A recently-arrived frame (within the 2s stale threshold) but a low rate:
            // below the 8 Hz live floor, at/above the 2 Hz degraded floor.
            Assert.AreEqual(SrdStreamHealth.Degraded, Classify(5.0f, 1.0f));
            Assert.AreEqual(SrdStreamHealth.Degraded, Classify(2.0f, 1.5f)); // boundary: exactly degraded min
        }

        [Test]
        public void Classification_ZeroRateOrStaleIsDropped()
        {
            Assert.AreEqual(SrdStreamHealth.Dropped, Classify(0f, 0f));
            Assert.AreEqual(SrdStreamHealth.Dropped, Classify(1.0f, 1.0f));   // below degraded min
            Assert.AreEqual(SrdStreamHealth.Dropped, Classify(10.0f, 5.0f));  // high rate but stale (frames stopped)
        }

        [Test]
        public void Classification_BoundaryRateJustBelowLiveIsDegraded()
        {
            // 7.99 Hz is below the 8 Hz live floor -> degraded, not dropped.
            Assert.AreEqual(SrdStreamHealth.Degraded, Classify(7.99f, 0.5f));
        }

        [Test]
        public void Component_DefaultsAreValid()
        {
            var go = new GameObject("TestHealth");
            try
            {
                var m = go.AddComponent<SrdStreamHealthMonitor>();
                Assert.Greater(m.liveMinHz, m.degradedMinHz);
                Assert.Greater(m.degradedMinHz, 0f);
                Assert.Greater(m.maxStaleSeconds, 0f);
                Assert.IsFalse(m.HasFrames);
                Assert.AreEqual(SrdStreamHealth.Dropped, m.Health); // starts dropped until frames arrive
            }
            finally
            {
                Object.DestroyImmediate(go);
            }
        }
    }
}
