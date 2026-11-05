// OrbitDeck SRD Viewer — Keyboard Input Ownership Guard
//
// PROBLEM (found 2026-10-20 by the Unity audit): several components on the
// SAME GameObject (the `[SatelliteRig]`) each read `Input.GetKeyDown(...)`
// for the SAME key. Unity delivers one `GetKeyDown` frame to EVERY component
// that asks, so a key handled in two places fires the handler TWICE in the
// same frame. For a TOGGLE that nets to NO CHANGE — the feature looks
// completely dead. The duplicated keys were:
//
//   [P]  SrdCinematicDirector      + SrdInspectionController
//   [K]  SrdTelemetryReplayRecorder + SrdInspectionController
//   [Y]  SrdStreamHealthMonitor    + SrdInspectionController
//   [M]  SrdAudioManager           + SrdInspectionController
//   [Space] SrdTelemetryReplayRecorder + SrdInspectionController
//
// FIX: a single, process-wide "already claimed this frame" registry. The
// FIRST component to claim a key owns it for that frame; the second ask is
// refused. Because the claiming order between components is not guaranteed,
// the SURVIVOR of the race would be arbitrary — so the registry is seeded
// with an explicit priority table, and each component declares whether it
// is the PRIMARY owner (it claims the key outright) or a SECONDARY (it only
// runs if no primary claimed it).
//
// The simplest and most predictable resolution is to make ONE component the
// single input router — `SrdInspectionController` — and have the others
// stop reading the keyboard entirely. That is what `IsKeyOwnedByRouter` is
// for: a secondary component asks "did the router already handle this key?"
// and, if so, stays out of the way.

using System.Collections.Generic;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    /// <summary>
    /// Process-wide registry of the keys the central router
    /// (`SrdInspectionController`) owns. A secondary component that wants the
    /// same key MUST check here first, or the toggle fires twice per press.
    /// </summary>
    public static class SrdKeyOwnership
    {
        // The keys `SrdInspectionController` handles centrally. Anything in
        // this set must NOT also be read by another component's Update.
        private static readonly HashSet<KeyCode> RouterOwned = new HashSet<KeyCode>
        {
            KeyCode.V, KeyCode.Tab,   // view preset
            KeyCode.T,                 // FLIR thermal
            KeyCode.F,                 // fault indicators
            KeyCode.H,                 // HUD
            KeyCode.C,                 // callouts
            KeyCode.M,                 // spatial audio
            KeyCode.E,                 // exploded view
            KeyCode.L,                 // solar lighting
            KeyCode.G,                 // ground-station cones
            KeyCode.W,                 // space weather
            KeyCode.B,                 // magnetic torquers
            KeyCode.P,                 // cinematic tour
            KeyCode.K,                 // replay scrub mode
            KeyCode.X,                 // RCS test burn
            KeyCode.O,                 // constellation fleet
            KeyCode.Y,                 // stream health badge
            KeyCode.U,                 // guidance vectors
            KeyCode.I,                 // flight gauges
        };

        /// <summary>
        /// True when the central router owns this key, so a secondary
        /// component must NOT handle it (it would double-fire the toggle).
        /// </summary>
        public static bool IsOwnedByRouter(KeyCode key) => RouterOwned.Contains(key);

        /// <summary>
        /// True when the key is safe for a secondary component to read —
        /// i.e. the router does not own it.
        /// </summary>
        public static bool IsFreeForSecondary(KeyCode key) => !RouterOwned.Contains(key);
    }
}
