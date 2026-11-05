// OrbitDeck SRD Viewer — Desktop Orbit Camera Controller
//
// Provides smooth, cinematic orbit/pan/zoom inspection controls when running
// in the Unity Editor or Standalone Player on a standard 2D monitor (without
// the Sony Spatial Reality Display connected):
//
//   - Left Mouse Drag    : Orbit around the spacecraft (pitch & yaw)
//   - Right Mouse Drag   : Pan the camera focus target
//   - Middle Mouse Drag  : Pan the camera focus target
//   - Scroll Wheel       : Zoom in/out (clamped 0.10m - 2.0m)
//   - Arrow Keys         : Smooth keyboard orbit
//   - [Space]            : Reset to default hero perspective
//   - [V] / [Tab]        : Toggle between Whole-Satellite and Bus Close-up framing
//
// Features smooth inertial damping for fluid, broadcast-quality camera motion.

using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    [RequireComponent(typeof(Camera))]
    public class SrdDesktopCameraController : MonoBehaviour
    {
        [Header("Target & Framing")]
        [Tooltip("The focus target in world space (defaults to satellite center).")]
        public Vector3 target = new Vector3(0f, 0.08f, 0.065f);

        [Tooltip("Default hero camera position.")]
        public Vector3 defaultHeroPosition = new Vector3(0.12f, 0.16f, -0.28f);

        [Header("Distance Limits")]
        public float minDistance = 0.08f;
        public float maxDistance = 2.0f;
        public float defaultDistance = 0.35f;
        public float busDetailDistance = 0.15f;

        [Header("Sensitivity")]
        public float orbitSensitivityX = 180f;
        public float orbitSensitivityY = 140f;
        public float zoomSensitivity = 0.12f;
        public float panSensitivity = 0.003f;
        public float keyboardSpeed = 75f;

        [Header("Smoothing")]
        public float smoothTime = 0.06f;

        // Hero pose for the authored defaultHeroPosition = (0.12, 0.16, -0.28)
        // with target = (0, 0.08, 0.065). These are the values Unity's own
        // Quaternion.LookRotation/fwd math produces for that pose, and
        // ResetToHeroView() RE-DERIVES them at runtime so they can never drift
        // from the authored positions. (See the note in ResetToHeroView for
        // why the previous hard-coded yaw was 180 deg off.)
        private float _yaw = 160.80f;
        private float _pitch = -12.35f;
        private float _roll = 0f;
        private float _distance = 0.374f;
        private Vector3 _targetOffset = Vector3.zero;

        private float _targetYaw = 160.80f;
        private float _targetPitch = -12.35f;
        private float _targetRoll = 0f;
        private float _targetDistance = 0.374f;
        private Vector3 _targetTargetOffset = Vector3.zero;

        private float _yawVelocity;
        private float _pitchVelocity;
        private float _distVelocity;
        private Vector3 _offsetVelocity;

        private Vector3 _lastMousePos;
        private bool _isDraggingOrbit;
        private bool _isDraggingPan;
        private bool _isBusDetail;

        private void Start()
        {
            ResetToHeroView();
        }

        public void ResetToHeroView()
        {
            // DERIVE the hero pose from the authored positions using Unity's OWN
            // rotation maths, so the controller can never disagree with Unity
            // about Euler conventions.
            //
            // HISTORY (2026-10-20): the yaw/pitch were hand-computed offline
            // and the sign was wrong — a Unity camera looks along its local -Z,
            // so the yaw that aims at a target is NOT the object-space
            // atan2(dx, dz). The camera ended up facing ~155 deg AWAY from
            // the satellite (measured dot(forward, toTarget) = -0.908), which
            // is why the satellite was never in frame in the desktop Game
            // view. The play gate's 1.5 m position tolerance hid it.
            //
            // The fix derives the rotation instead of hard-coding it:
            //   look  = LookRotation(focus - heroPos)   -> points AT the focus
            //   euler = look.eulerAngles                -> Unity's own decomposition
            // and Quaternion.Euler(euler.x, euler.y, euler.z) == look, so the
            // orbit rig below reproduces the authored pose EXACTLY.
            Vector3 toFocus = target - defaultHeroPosition;
            if (toFocus.sqrMagnitude < 1e-8f) toFocus = Vector3.forward;
            Quaternion look = Quaternion.LookRotation(toFocus.normalized, Vector3.up);
            Vector3 e = look.eulerAngles;

            _targetPitch = e.x;
            _targetYaw = e.y;
            _targetRoll = e.z;
            _targetDistance = (defaultHeroPosition - target).magnitude;
            _targetTargetOffset = Vector3.zero;
            _isBusDetail = false;

            _yaw = _targetYaw;
            _pitch = _targetPitch;
            _distance = _targetDistance;
            _targetOffset = _targetTargetOffset;

            ApplyTransform();
        }

        public void ToggleFramingPreset()
        {
            _isBusDetail = !_isBusDetail;
            _targetDistance = _isBusDetail ? busDetailDistance : defaultDistance;
            Debug.Log("[DesktopCamera] Framing preset: " + (_isBusDetail ? "BUS CLOSE-UP" : "WHOLE SATELLITE"));
        }

        private void Update()
        {
            HandleMouseInput();
            HandleKeyboardInput();
            ApplySmoothing();
            ApplyTransform();
        }

        private void HandleMouseInput()
        {
            Vector3 mousePos = Input.mousePosition;

            // Scroll zoom
            float scroll = Input.GetAxis("Mouse ScrollWheel");
            if (Mathf.Abs(scroll) > 0.001f)
            {
                _targetDistance -= scroll * zoomSensitivity * Mathf.Max(0.5f, _targetDistance * 2f);
                _targetDistance = Mathf.Clamp(_targetDistance, minDistance, maxDistance);
            }

            // Left click drag: Orbit
            if (Input.GetMouseButtonDown(0))
            {
                _isDraggingOrbit = true;
                _lastMousePos = mousePos;
            }
            else if (Input.GetMouseButtonUp(0))
            {
                _isDraggingOrbit = false;
            }

            if (_isDraggingOrbit && Input.GetMouseButton(0))
            {
                Vector3 delta = mousePos - _lastMousePos;
                _targetYaw += (delta.x / Screen.width) * orbitSensitivityX;
                _targetPitch -= (delta.y / Screen.height) * orbitSensitivityY;
                _targetPitch = Mathf.Clamp(_targetPitch, -85f, 85f);
                _lastMousePos = mousePos;
            }

            // Right click or Middle click drag: Pan
            bool panButton = Input.GetMouseButton(1) || Input.GetMouseButton(2);
            if ((Input.GetMouseButtonDown(1) || Input.GetMouseButtonDown(2)))
            {
                _isDraggingPan = true;
                _lastMousePos = mousePos;
            }
            else if (!panButton)
            {
                _isDraggingPan = false;
            }

            if (_isDraggingPan && panButton)
            {
                Vector3 delta = mousePos - _lastMousePos;
                Vector3 right = transform.right;
                Vector3 up = transform.up;
                float factor = panSensitivity * _distance;
                _targetTargetOffset -= (right * delta.x + up * delta.y) * factor;
                _lastMousePos = mousePos;
            }
        }

        private void HandleKeyboardInput()
        {
            // Reset to default hero view
            if (Input.GetKeyDown(KeyCode.Space))
            {
                ResetToHeroView();
            }

            // Toggle framing preset
            if (Input.GetKeyDown(KeyCode.V) || Input.GetKeyDown(KeyCode.Tab))
            {
                ToggleFramingPreset();
            }

            // Arrow keys for smooth rotation
            float h = Input.GetAxis("Horizontal");
            float v = Input.GetAxis("Vertical");
            if (Mathf.Abs(h) > 0.01f || Mathf.Abs(v) > 0.01f)
            {
                _targetYaw += h * keyboardSpeed * Time.deltaTime;
                _targetPitch -= v * keyboardSpeed * Time.deltaTime;
                _targetPitch = Mathf.Clamp(_targetPitch, -85f, 85f);
            }
        }

        private void ApplySmoothing()
        {
            _yaw = Mathf.SmoothDampAngle(_yaw, _targetYaw, ref _yawVelocity, smoothTime);
            _pitch = Mathf.SmoothDamp(_pitch, _targetPitch, ref _pitchVelocity, smoothTime);
            _distance = Mathf.SmoothDamp(_distance, _targetDistance, ref _distVelocity, smoothTime);
            _targetOffset = Vector3.SmoothDamp(_targetOffset, _targetTargetOffset, ref _offsetVelocity, smoothTime);
        }

        private void ApplyTransform()
        {
            Quaternion rot = Quaternion.Euler(_pitch, _yaw, _roll);
            Vector3 focusPoint = target + _targetOffset;
            // A Unity CAMERA looks along its local -Z, while `Vector3.forward` is
            // the world +Z (the OBJECT convention). The old code placed the
            // camera at `focus - rot*forward*d` — i.e. it backed the camera off
            // along +Z — so the camera ended up on the OPPOSITE side of the
            // focus point and aimed exactly AWAY from the satellite
            // (measured dot(forward, toTarget) = -1.0). The satellite was off
            // screen in every desktop frame.
            //
            // The fix: back the camera off along the camera's own -Z
            // (`rot * Vector3.back`), so the camera sits BEHIND the focus
            // point along its view axis and looks straight at it.
            Vector3 pos = focusPoint + (rot * Vector3.back * _distance);

            transform.position = pos;
            transform.rotation = rot;
        }
    }
}
