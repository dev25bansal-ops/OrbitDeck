// OrbitDeck SRD Viewer — EditMode tests for SrdFlirPalette (temperature ramp).
//
// SCOPE: pure logic only. SrdFlirPalette.ForTemperature is a static method
// returning UnityEngine.Color (a plain value type — no GPU, no scene, no
// display needed in batchmode).
//
// WEB PARITY — temperature ramp: the 6 stops are a 1:1 port of
// src/web/src/components/3d/thermalPalette.ts THERMAL_STOPS (lines 58-65),
// normalised positions over the [-20 °C, 100 °C] span (temp = -20 + 120*norm):
//
//     norm   temp      rgb (web)
//     0.00  -20.0 °C   (0.00, 0.00, 0.00)  black
//     0.25   10.0 °C   (0.30, 0.00, 0.45)  deep purple
//     0.45   34.0 °C   (0.85, 0.10, 0.10)  red
//     0.60   52.0 °C   (1.00, 0.45, 0.05)  orange
//     0.80   76.0 °C   (1.00, 0.95, 0.20)  yellow
//     1.00  100.0 °C   (1.00, 1.00, 1.00)  white-hot
//
// Non-finite parity (documented web behavior, thermalPalette.ts:67-83):
//   NaN      -> white-hot tail (Math.max/min do not fold NaN; the segment loop
//               finds nothing and the setRGB(1,1,1) fallback fires)
//   -Infinity-> clamps to the black (cold) end
//   +Infinity-> clamps to the white-hot end
//
// STATUS COLORS — deliberately OUT OF SCOPE here. When this test file was
// drafted, SrdFlirPalette.ForStatus existed (first as an invented
// green/amber/red map, then as a port of the web's getThermalColorFromString).
// The parity lane (review-unity-parity) is actively re-architecting status
// coloring: ForStatus has been removed from the palette and per-node status
// colors are now inline hexes in SrdSatelliteRenderer (0xef4444 critical,
// 0xf59e0b warning, 0x94a3b8 slate, 0x10b981 locked — matching the web's
// tuning.ts per-node GLTF path). Because ForStatus's presence/shape is in flux
// and the new colors live in a MonoBehaviour (private fields, scene-wired),
// this suite does NOT couple to them: it tests the stable ForTemperature ramp
// only. A hard reference to a method that may not exist would break the
// test-assembly compile and thus the whole green gate. The status-color parity
// is verified by the parity lane's own renderer tests.

using System;
using System.Collections.Generic;
using NUnit.Framework;
using OrbitDeck.SrdViewer;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Tests
{
    [TestFixture]
    public class SrdFlirPaletteTests
    {
        private const float Eps = 1e-4f; // float32 ramp math; stop colors are 2-decimal

        // (tempC, expected web stop color) — the exact stop temperatures.
        private static IEnumerable<object[]> StopCases()
        {
            yield return new object[] { -20.0f, new Color(0.00f, 0.00f, 0.00f) }; // black
            yield return new object[] {  10.0f, new Color(0.30f, 0.00f, 0.45f) }; // deep purple
            yield return new object[] {  34.0f, new Color(0.85f, 0.10f, 0.10f) }; // red
            yield return new object[] {  52.0f, new Color(1.00f, 0.45f, 0.05f) }; // orange
            yield return new object[] {  76.0f, new Color(1.00f, 0.95f, 0.20f) }; // yellow
            yield return new object[] { 100.0f, new Color(1.00f, 1.00f, 1.00f) }; // white-hot
        }

        [TestCaseSource(nameof(StopCases))]
        public void ForTemperature_ExactStopTemperatures_MatchWebStops(float tempC, Color expected)
        {
            Color c = SrdFlirPalette.ForTemperature(tempC);
            Assert.LessOrEqual(Math.Abs(c.r - expected.r), Eps, $"r at {tempC}C: got {c.r}, want {expected.r}");
            Assert.LessOrEqual(Math.Abs(c.g - expected.g), Eps, $"g at {tempC}C: got {c.g}, want {expected.g}");
            Assert.LessOrEqual(Math.Abs(c.b - expected.b), Eps, $"b at {tempC}C: got {c.b}, want {expected.b}");
        }

        [Test]
        public void ForTemperature_MidpointsBetweenStops_LerpLinearly()
        {
            // -5 °C is the exact midpoint of the -20 (black) → 10 (purple)
            // segment (norm 0.125 = halfway of 0.00..0.25):
            //   lerp((0,0,0),(0.30,0,0.45), 0.5) = (0.15, 0.00, 0.225)
            Color c = SrdFlirPalette.ForTemperature(-5.0f);
            Assert.LessOrEqual(Math.Abs(c.r - 0.15f), Eps);
            Assert.LessOrEqual(Math.Abs(c.g - 0.00f), Eps);
            Assert.LessOrEqual(Math.Abs(c.b - 0.225f), Eps);

            // 92 °C sits at 2/3 of the 76 (yellow) → 100 (white-hot) segment
            // (16 °C of a 24 °C span; norm 0.9333):
            //   r = 1.00
            //   g = 0.95 + 0.05*(2/3) = 0.9833
            //   b = 0.20 + 0.80*(2/3) = 0.7333
            Color c2 = SrdFlirPalette.ForTemperature(92.0f);
            Assert.LessOrEqual(Math.Abs(c2.r - 1.00f), Eps);
            Assert.LessOrEqual(Math.Abs(c2.g - 0.9833f), Eps);
            Assert.LessOrEqual(Math.Abs(c2.b - 0.7333f), Eps);
        }

        [Test]
        public void ForTemperature_LumaMonotonicAcrossRamp()
        {
            // Perceived brightness (BT.709 luma — the same formula the web
            // thermalPalette.test.ts uses for its severity check) must never
            // decrease from cold to hot. This is the meaningful monotonicity
            // of the ramp; individual channels are NOT all monotonic (see
            // BlueChannelDipsBetweenRedAndOrange).
            float prevLuma = -1f;
            for (float t = -20f; t <= 100f + Eps; t += 0.5f)
            {
                Color c = SrdFlirPalette.ForTemperature(t);
                float luma = 0.2126f * c.r + 0.7152f * c.g + 0.0722f * c.b;
                Assert.GreaterOrEqual(luma, prevLuma - Eps, $"luma decreased at {t}C");
                prevLuma = luma;
            }
        }

        [Test]
        public void ForTemperature_BlueChannelDipsBetweenRedAndOrange_WebParity()
        {
            // Pinned WEB behavior, not a C# bug: the ramp's red stop (34 °C)
            // has b=0.10 and the orange stop (52 °C) has b=0.05 — the blue
            // channel DECREASES across that segment (both twins do; the web
            // stop table is the source of truth). Assert the C# mirrors it:
            //   at 34 C  b ≈ 0.10
            //   at 52 C  b ≈ 0.05  (< the red stop)
            //   luma at 52 C > luma at 34 C  (brightness still rises)
            Color atRed = SrdFlirPalette.ForTemperature(34.0f);
            Color atOrange = SrdFlirPalette.ForTemperature(52.0f);
            Assert.Less(atOrange.b, atRed.b, "blue must dip red->orange exactly as the web table defines");
            float lumaRed = 0.2126f * atRed.r + 0.7152f * atRed.g + 0.0722f * atRed.b;
            float lumaOrange = 0.2126f * atOrange.r + 0.7152f * atOrange.g + 0.0722f * atOrange.b;
            Assert.Greater(lumaOrange, lumaRed);
        }

        [Test]
        public void ForTemperature_NonFinite_MirrorsWebParity()
        {
            // NaN -> white-hot (the web's documented dead-reading behavior).
            Assert.AreEqual(Color.white, SrdFlirPalette.ForTemperature(float.NaN));
            // -Inf -> black (cold end), +Inf -> white-hot.
            Assert.AreEqual(Color.black, SrdFlirPalette.ForTemperature(float.NegativeInfinity));
            Assert.AreEqual(Color.white, SrdFlirPalette.ForTemperature(float.PositiveInfinity));
        }

        [Test]
        public void ForTemperature_ClampsBelowMinAndAboveMax()
        {
            Assert.AreEqual(Color.black, SrdFlirPalette.ForTemperature(-55.0f));
            Assert.AreEqual(Color.black, SrdFlirPalette.ForTemperature(-20.001f));
            Assert.AreEqual(Color.white, SrdFlirPalette.ForTemperature(200.0f));
            Assert.AreEqual(Color.white, SrdFlirPalette.ForTemperature(100.001f));
        }
    }
}
