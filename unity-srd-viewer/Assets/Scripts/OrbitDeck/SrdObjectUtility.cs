// OrbitDeck SRD Viewer — runtime-safe object destruction helper.
//
// FIX (2026-10-20): several components called `DestroyImmediate(...)` on
// runtime-created objects (the colliders stripped from CreatePrimitive
// meshes, in SrdStreamHealthMonitor, SrdEarthAtmosphere,
// SrdSpaceWeatherEnvironment, SrdFlightGauges, SrdThermalLegend and
// SrdConstellationFleetVisualizer). `DestroyImmediate` is an EDIT-MODE API:
// at runtime it destroys the object immediately and skips the deferred
// cleanup Unity expects, which is unsafe in a player build (and prints
// engine warnings). The correct runtime call is `Destroy`, which defers the
// destruction to the end of the frame.
//
// The helper picks the right call for the current mode so the SAME code path
// works in the editor, in a player build and in EditMode tests (where
// `Destroy` is deferred and would leave the object alive until the next
// frame — which would leak a collider into the next assertion).

using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public static class SrdObjectUtility
    {
        /// <summary>
        /// Destroy a runtime-created UnityEngine.Object safely for the current
        /// mode: `Destroy` in play mode (deferred, player-safe),
        /// `DestroyImmediate` in edit mode (so EditMode tests observe the
        /// destruction immediately).
        /// </summary>
        public static void DestroyRuntimeObject(Object obj)
        {
            if (obj == null) return;
            if (Application.isPlaying) Object.Destroy(obj);
            else Object.DestroyImmediate(obj);
        }
    }
}
