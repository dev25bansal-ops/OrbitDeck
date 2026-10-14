// OrbitDeck SRD Viewer — thermal (FLIR) false-color palette + component status colors.
//
// The 6-stop ramp is a 1:1 port of src/web/src/components/3d/thermalPalette.ts
// (THERMAL_STOPS): normalized positions over the [-20°C, 100°C] range.
//
//     0.00  -20.0 °C  black
//     0.25   10.0 °C  deep purple
//     0.45   34.0 °C  red
//     0.60   52.0 °C  orange
//     0.80   76.0 °C  yellow
//     1.00  100.0 °C  white-hot
//
// Web parity notes (W59):
//  - A NaN temperature in the web renderer falls through to the WHITE-HOT tail
//    (the hottest colour), never clamped. We mirror that: non-finite → white-hot,
//    so a dead thermal reading reads as "emergency hot" the same way the web
//    twin paints it, and the two twins never disagree on a faulted node.
//  - -Infinity clamps to the black (cold) end in the web renderer (the documented
//    NaN/-Inf asymmetry); we mirror it.

using System;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public static class SrdFlirPalette
    {
        private const float T_MIN = -20.0f;
        private const float T_MAX = 100.0f;

        // position, r, g, b — exactly the web THERMAL_STOPS table.
        private static readonly (float pos, Color col)[] Stops =
        {
            (0.00f, new Color(0.00f, 0.00f, 0.00f)), // black
            (0.25f, new Color(0.30f, 0.00f, 0.45f)), // deep purple
            (0.45f, new Color(0.85f, 0.10f, 0.10f)), // red
            (0.60f, new Color(1.00f, 0.45f, 0.05f)), // orange
            (0.80f, new Color(1.00f, 0.95f, 0.20f)), // yellow
            (1.00f, new Color(1.00f, 1.00f, 1.00f)), // white-hot
        };

        public static Color ForTemperature(float tempC)
        {
            // Web parity: NaN → white-hot tail (NOT clamped); -Inf → black end.
            if (float.IsNaN(tempC)) return Color.white;
            if (tempC == float.NegativeInfinity) return Stops[0].col;
            if (tempC == float.PositiveInfinity) return Color.white;

            float t = (tempC - T_MIN) / (T_MAX - T_MIN);
            t = Mathf.Clamp01(t);
            // Find the last stop at or before t and lerp to the next one — the
            // same segment walk the web getThermalColorInto performs.
            for (int i = 0; i < Stops.Length - 1; i++)
            {
                if (t <= Stops[i + 1].pos)
                {
                    float span = Stops[i + 1].pos - Stops[i].pos;
                    float f = span <= 0f ? 0f : (t - Stops[i].pos) / span;
                    return Color.Lerp(Stops[i].col, Stops[i + 1].col, f);
                }
            }
            return Stops[Stops.Length - 1].col;
        }

        // ComponentStatus values, verbatim from src/web/src/types/satellite.ts:
        // 'nominal' | 'warning' | 'critical' | 'emergency' | 'offline' | 'recovering'
        public static Color ForStatus(string status)
        {
            switch (status)
            {
                case "nominal": return new Color(0.20f, 0.85f, 0.45f); // green
                case "warning": return new Color(1.00f, 0.72f, 0.10f); // amber
                case "critical": return new Color(0.95f, 0.30f, 0.10f); // red-orange
                case "emergency": return Color.white; // white-hot — matches the FLIR emergency
                case "offline": return new Color(0.35f, 0.35f, 0.40f); // dim grey
                case "recovering": return new Color(0.30f, 0.75f, 0.95f); // cyan
                default: return Color.white;
            }
        }
    }
}
