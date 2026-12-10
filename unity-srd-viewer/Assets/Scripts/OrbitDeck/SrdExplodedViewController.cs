// OrbitDeck SRD Viewer — Holographic Subsystem Exploded View Controller
//
// Designed for the Sony Spatial Reality Display (ELF-SR1 / ELF-SR2).
// When toggled via [E], spacecraft structural panels, solar arrays,
// radiator louvers, and avionics hatches smoothly displace outward along
// their subsystem normal vectors, revealing the internal flight avionics
// (OBC, PCDU, Battery Pack, Reaction Wheel deck) in full holographic stereo depth.
//
// Pressing [E] smoothly returns all components to their flight configuration
// via cubic SmoothDamp interpolation.

using System.Collections.Generic;
using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdExplodedViewController : MonoBehaviour
    {
        [Header("Exploded View State")]
        public bool isExploded = false;
        public float explodedOffsetMeters = 0.045f; // ~4.5 cm displacement in display space
        public float transitionDuration = 0.6f;

        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;

        private class ExplodedPart
        {
            public Transform transform;
            public Vector3 initialLocalPos;
            public Vector3 currentVelocity;
            public Vector3 displacementDir;
        }

        private readonly List<ExplodedPart> _parts = new List<ExplodedPart>();
        private bool _initialized = false;

        private void Awake()
        {
            if (satelliteRenderer == null) satelliteRenderer = GetComponent<SrdSatelliteRenderer>();
            if (satelliteRenderer == null) satelliteRenderer = Object.FindAnyObjectByType<SrdSatelliteRenderer>();
        }

        private void Start()
        {
            InitializeParts();
        }

        public void ToggleExplodedView()
        {
            isExploded = !isExploded;
            Debug.Log("[SRD-Exploded] Subsystem Exploded View: " + (isExploded ? "EXPANDED" : "COLLAPSED"));
        }

        private void InitializeParts()
        {
            if (_initialized || satelliteRenderer == null || satelliteRenderer.satelliteRoot == null) return;

            var root = satelliteRenderer.satelliteRoot;

            // Register structural panels and components with their expansion directions
            RegisterPart(root, "SOLAR_ARRAY_PORT", new Vector3(-1f, 0f, 0f));
            RegisterPart(root, "SOLAR_ARRAY_STARBOARD", new Vector3(1f, 0f, 0f));
            RegisterPart(root, "RADIATOR", new Vector3(0f, 0f, -1f));
            RegisterPart(root, "RADIATOR_TRIM", new Vector3(0f, 0f, -1.1f));
            RegisterPart(root, "HATCH_AVIONICS", new Vector3(0f, 1f, 0f));
            RegisterPart(root, "BUS_DECK_TOP", new Vector3(0f, 0.8f, 0f));
            RegisterPart(root, "BUS_DECK_BOT", new Vector3(0f, -0.8f, 0f));
            RegisterPart(root, "LAUNCH_ADAPTER_RING", new Vector3(0f, -1.2f, 0f));
            RegisterPart(root, "DISH", new Vector3(0f, 0f, 1.2f));

            // Star tracker hoods move forward and outward
            RegisterPart(root, "ST_1_HOOD", new Vector3(-0.5f, 0.5f, 0.8f));
            RegisterPart(root, "ST_2_HOOD", new Vector3(0.5f, 0.5f, 0.8f));

            // Reaction wheel housings expand slightly to reveal internal rotors
            RegisterPart(root, "RW_1_HOUSING", new Vector3(0.6f, 0.4f, -0.2f).normalized);
            RegisterPart(root, "RW_2_HOUSING", new Vector3(-0.6f, 0.4f, -0.2f).normalized);
            RegisterPart(root, "RW_3_HOUSING", new Vector3(0.6f, 0.4f, 0.2f).normalized);
            RegisterPart(root, "RW_4_HOUSING", new Vector3(-0.6f, 0.4f, 0.2f).normalized);

            // Avionics modules float into view
            RegisterPart(root, "OBC_MODULE", new Vector3(0f, 0.3f, -0.5f));
            RegisterPart(root, "BATTERY_PACK", new Vector3(0f, -0.3f, -0.5f));
            RegisterPart(root, "PCDU_UNIT", new Vector3(0.4f, 0f, 0f));

            _initialized = true;
        }

        private void RegisterPart(Transform root, string nodeName, Vector3 dir)
        {
            var t = FindChildRecursive(root, nodeName);
            if (t != null)
            {
                _parts.Add(new ExplodedPart
                {
                    transform = t,
                    initialLocalPos = t.localPosition,
                    displacementDir = dir.normalized
                });
            }
        }

        private Transform FindChildRecursive(Transform parent, string name)
        {
            if (parent.name == name) return parent;
            for (int i = 0; i < parent.childCount; i++)
            {
                var found = FindChildRecursive(parent.GetChild(i), name);
                if (found != null) return found;
            }
            return null;
        }

        private void Update()
        {
            if (Input.GetKeyDown(KeyCode.E) && !SrdKeyOwnership.IsOwnedByRouter(KeyCode.E))
            {
                ToggleExplodedView();
            }

            if (!_initialized)
            {
                InitializeParts();
                if (!_initialized) return;
            }

            // Animate each component toward its target exploded position
            float targetOffset = isExploded ? explodedOffsetMeters : 0f;

            foreach (var part in _parts)
            {
                if (part.transform == null) continue;

                Vector3 targetPos = part.initialLocalPos + (part.displacementDir * targetOffset);
                part.transform.localPosition = Vector3.SmoothDamp(
                    part.transform.localPosition,
                    targetPos,
                    ref part.currentVelocity,
                    transitionDuration
                );
            }
        }
    }
}
