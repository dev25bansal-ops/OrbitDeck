// OrbitDeck SRD Viewer — Cinematic Presentation Director
//
// Designed for executive demos, customer presentations, and training reviews
// on the Sony Spatial Reality Display:
//   - Autonomous smooth multi-angle choreography inside the 3D volume
//   - Sequence:
//       1. Nadir Orbital Overview (Whole satellite + Earth horizon)
//       2. Solar Array Sun Tracking Reveal
//       3. Subsystem Exploded View Showcase (Automatic [E] trigger)
//       4. High-Speed ADCS Wheel Deck Inspection
//   - Hotkey: [P] Toggle Cinematic Tour on/off

using System.Collections;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdCinematicDirector : MonoBehaviour
    {
        public bool isCinematicActive = false;
        public float shotDuration = 8.0f;

        [SerializeField] private SrdInspectionController inspectionController;
        [SerializeField] private SrdExplodedViewController explodedController;

        private int _currentShotIndex = 0;
        private float _shotTimer = 0f;

        // FIX (2026-10-20): the "gentle continuous cinematic pan" used to call
        // `transform.Rotate(...)` on the SAME GameObject whose
        // `transform.localRotation` SrdInspectionController overwrites every
        // frame (mouse drag, arrow keys, the [Space] reset). Two writers on one
        // transform => the shot poses were clobbered and the pan juddered.
        // The pan is now ROUTED THROUGH the inspection controller, which is
        // the single writer of the rig's rotation. When no controller is
        // present the director falls back to its OWN child pivot, so the pan
        // still works (on a different transform) instead of fighting.
        private Transform _panPivot;

        private void Awake()
        {
            if (inspectionController == null) inspectionController = GetComponent<SrdInspectionController>();
            if (explodedController == null) explodedController = GetComponent<SrdExplodedViewController>();
        }

        public void ToggleCinematicTour()
        {
            isCinematicActive = !isCinematicActive;
            if (isCinematicActive)
            {
                _currentShotIndex = 0;
                _shotTimer = 0f;
                ApplyShot(0);
            }
            else
            {
                // Return to neutral view.
                if (inspectionController != null)
                {
                    inspectionController.SetPreset(SrdViewPreset.WholeSatellite);
                }
                // FIX (2026-10-20): the neutral rotation reset was INSIDE the
                // `if (inspectionController != null)` block, so the rig was
                // left in whatever cinematic pose it had whenever the
                // inspection controller was absent. Reset it unconditionally.
                ResetRigRotation();
                if (explodedController != null && explodedController.isExploded)
                {
                    explodedController.ToggleExplodedView();
                }
            }
            Debug.Log("[SRD-Director] Cinematic Presentation Mode: " + (isCinematicActive ? "ACTIVE" : "OFF"));
        }

        private void Update()
        {
            // [P] is CENTRALLY owned by SrdInspectionController (it is the
            // single input router for the rig). Reading it here as well made
            // the toggle fire TWICE per press — which nets to NO CHANGE, so
            // the cinematic tour looked completely dead.
            if (Input.GetKeyDown(KeyCode.P) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.P))
            {
                ToggleCinematicTour();
            }

            if (!isCinematicActive) return;

            _shotTimer += Time.deltaTime;
            if (_shotTimer >= shotDuration)
            {
                _shotTimer = 0f;
                _currentShotIndex = (_currentShotIndex + 1) % 4;
                ApplyShot(_currentShotIndex);
            }

            // Gentle continuous cinematic pan during each shot.
            //
            // FIX (2026-10-20): this used to rotate the DIRECTOR's own
            // transform (`transform.Rotate`), which is the rig transform the
            // inspection controller also owns and overwrites every frame. The
            // pan now goes through the inspection controller (the single
            // writer of the rig rotation); without a controller it runs on the
            // director's own child pivot, so it never fights a second writer.
            float panRate = 12f * Time.deltaTime;
            if (inspectionController != null)
            {
                inspectionController.AddYawOffset(panRate);
            }
            else
            {
                EnsurePanPivot();
                if (_panPivot != null) _panPivot.Rotate(Vector3.up, panRate, Space.Self);
            }
        }

        /// <summary>
        /// Create (once) the child transform the director pans. Kept at the
        /// identity pose so the rig's own rotation still carries the shot pose.
        /// </summary>
        private void EnsurePanPivot()
        {
            if (_panPivot != null) return;
            var go = new GameObject("Cinematic_PanPivot");
            go.transform.SetParent(transform, false);
            go.transform.localPosition = Vector3.zero;
            go.transform.localRotation = Quaternion.identity;
            go.transform.localScale = Vector3.one;
            _panPivot = go.transform;
        }

        /// <summary>
        /// Clear the shot pose and the pan offset, so leaving the tour returns
        /// the rig to its neutral orientation.
        /// </summary>
        private void ResetRigRotation()
        {
            if (inspectionController != null)
            {
                inspectionController.SetManualOrientation(Vector3.zero);
            }
            else
            {
                transform.localRotation = Quaternion.identity;
            }
            if (_panPivot != null) _panPivot.localRotation = Quaternion.identity;
        }

        /// <summary>
        /// Apply a shot pose to the rig.
        ///
        /// FIX (2026-10-20): the shot poses wrote `transform.localRotation`
        /// DIRECTLY, which is the same property the inspection controller owns
        /// — the next controller write (mouse drag, arrow keys, the [Space]
        /// reset) snapped the rig back and the pan juddered. Route the pose
        /// through the controller so there is exactly ONE writer of the rig's
        /// rotation. Without a controller, write the transform directly.
        /// </summary>
        private void SetRigOrientation(Vector3 eulerDegrees)
        {
            if (inspectionController != null)
            {
                inspectionController.SetManualOrientation(eulerDegrees);
            }
            else
            {
                transform.localRotation = Quaternion.Euler(eulerDegrees);
            }
        }

        private void ApplyShot(int index)
        {
            switch (index)
            {
                case 0:
                    // Shot 1: Whole Satellite Overview
                    if (inspectionController != null) inspectionController.SetPreset(SrdViewPreset.WholeSatellite);
                    if (explodedController != null && explodedController.isExploded) explodedController.ToggleExplodedView();
                    SetRigOrientation(new Vector3(20f, 0f, 0f));
                    Debug.Log("[SRD-Director] Shot 1: Whole Satellite Nadir Overview");
                    break;

                case 1:
                    // Shot 2: Solar Rig Angle
                    if (inspectionController != null) inspectionController.SetPreset(SrdViewPreset.WholeSatellite);
                    SetRigOrientation(new Vector3(35f, -45f, 0f));
                    Debug.Log("[SRD-Director] Shot 2: Solar Array Sun Tracking");
                    break;

                case 2:
                    // Shot 3: Exploded View Internal Avionics
                    if (inspectionController != null) inspectionController.SetPreset(SrdViewPreset.BusDetail);
                    if (explodedController != null && !explodedController.isExploded) explodedController.ToggleExplodedView();
                    SetRigOrientation(new Vector3(15f, 30f, 0f));
                    Debug.Log("[SRD-Director] Shot 3: Internal Avionics Exploded Showcase");
                    break;

                case 3:
                    // Shot 4: ADCS Reaction Wheel Deck Inspection
                    if (explodedController != null && explodedController.isExploded) explodedController.ToggleExplodedView();
                    if (inspectionController != null) inspectionController.SetPreset(SrdViewPreset.BusDetail);
                    SetRigOrientation(new Vector3(25f, -60f, 0f));
                    Debug.Log("[SRD-Director] Shot 4: Reaction Wheel Deck Inspection");
                    break;
            }
        }
    }
}
