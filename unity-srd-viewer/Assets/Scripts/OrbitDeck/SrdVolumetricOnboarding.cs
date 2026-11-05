// OrbitDeck SRD Viewer — SRD-Native Volumetric Onboarding Cards + Help Overlay
//
// The desktop Game view already has an IMGUI mission-control HUD
// (`SrdDesktopOverlay`, F1). The PHYSICAL Sony SR Display, however, has no
// 2D screen surface — it renders a glasses-free volumetric scene. On that
// path a first-time operator gets no guidance at all: the 3D HUD in
// `SrdViewerBootstrap` shows mission clock / health / alarms, and the
// volumetric side panels (thermal legend on the right, flight gauges on the
// left) appear only when their feature is active. Nothing teaches the
// gestures, the hotkeys, or the display-volume safe zone.
//
// This component fills that gap with native 3D volumetric content:
//
//   * A short onboarding card stack, rendered as floating TextMesh panels
//     INSIDE the SRD content volume (same safe zone the HUD uses:
//     x in [-0.17, 0.17] m, y in [0, 0.146] m, z = 0.065 m), shown on
//     startup and paging through:
//       1. Welcome / what OrbitDeck is
//       2. Perception: where to stand, the volume safe zone, eye-height cue
//       3. Gestures: orbit on desktop, volumetric framing on the display
//       4. Hotkeys cheat sheet (mirrors SrdDesktopOverlay)
//       5. Safe-zone + fault-injection explainer
//   * A persistent help overlay: a small "HELP" card anchored at the top
//     of the volume that can be re-opened at any time with the
//     `?` / F1 key (F1 is already the desktop overlay's toggle; both
//     components listen so the same key works on either path).
//   * Card backdrops are translucent URP Unlit quads so the cards read as
//     holographic panels floating in space, not as screen-space UI.
//
// Hotkey: [?] or [F1] toggles the help card; [N] / [Enter] advances,
// [Esc] dismisses the onboarding stack. The component only reads keys the
// central router (`SrdKeyOwnership`) does not own — `?` (Slash with Shift),
// F1, N and Esc are all free.

using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    public class SrdVolumetricOnboarding : MonoBehaviour
    {
        [Header("Onboarding behaviour")]
        [Tooltip("Show the onboarding card stack on startup (default true).")]
        public bool showOnboardingOnStart = true;

        [Tooltip("Close the help overlay with Esc / F1 (default true).")]
        public bool allowDismiss = true;

        [Header("Positioning in Display Volume")]
        [Tooltip("Local position of the card stack root, inside the SRD content volume.")]
        public Vector3 cardPosition = new Vector3(0f, 0.075f, 0.065f);
        public float cardWidth = 0.30f;
        public float cardHeight = 0.105f;

        // The five onboarding cards. Order is the paging order.
        private static readonly string[] CardTitles =
        {
            "WELCOME TO ORBITDECK",
            "VOLUMETRIC DISPLAY",
            "ORBIT & INSPECT",
            "HOTKEYS CHEAT SHEET",
            "TRUE 3D FLIR [T]",
        };

        private static readonly string[] CardBodies =
        {
            "ORBITDECK 3D DIGITAL TWIN\nOPS-SAT live telemetry on the Sony SR Display.\nStand centered, eyes at the guide mark.",
            "GLASSES-FREE VOLUMETRIC VIEW\nKeep the satellite inside the 0.34 x 0.14 m volume.\nHUD on top, status below, gauges at edges.",
            "DESKTOP: left-drag orbit, right-drag pan, scroll zoom.\nDISPLAY: lean / step to parallax the hologram.\n[V] cycles view presets, [F] fault indicators.",
            "[T] FLIR  [F] Faults  [E] Exploded  [C] Callouts\n[I] Gauges  [P] Cinematic  [K] Replay  [M] Audio\n[1-5] Fault injection  [H] HUD  [R] Reset view",
            "Press [T] for FLIR thermal paint.\nRight edge: thermal legend (peak temp marker).\nLeft edge: battery / propellant / RF gauges [I].",
        };

        public int CardCount => CardTitles.Length;
        public int CurrentCardIndex => _cardIndex;
        public bool IsOnboardingVisible => _onboardingVisible;
        public bool IsHelpVisible => _helpVisible;

        internal GameObject CardRoot => _cardRoot;
        internal GameObject HelpRoot => _helpRoot;

        private int _cardIndex;
        private bool _onboardingVisible;
        private bool _helpVisible;

        private GameObject _cardRoot;
        private GameObject _helpRoot;
        private TextMesh _cardTitleText;
        private TextMesh _cardBodyText;
        private TextMesh _cardPageText;
        private Material _cardBackdropMaterial;
        private Material _helpBackdropMaterial;
        private Material _unlitWhite;
        private bool _built;

        private void Awake()
        {
            _onboardingVisible = showOnboardingOnStart;
        }

        private void Start()
        {
            EnsureMaterials();
            BuildCards();
            BuildHelpOverlay();
            RefreshCard();
            SetVisibility();
        }

        // ------------------------------------------------------------------
        // Public API (also used by tests / other controllers)
        // ------------------------------------------------------------------

        /// <summary>Show the onboarding stack, restarting at the first card.</summary>
        public void ShowOnboarding()
        {
            _cardIndex = 0;
            _onboardingVisible = true;
            RefreshCard();
            SetVisibility();
        }

        /// <summary>Hide the onboarding stack.</summary>
        public void DismissOnboarding()
        {
            _onboardingVisible = false;
            SetVisibility();
        }

        /// <summary>Advance one card; dismisses the stack past the last card.</summary>
        public void NextCard()
        {
            _cardIndex++;
            if (_cardIndex >= CardTitles.Length)
            {
                _onboardingVisible = false;
            }
            RefreshCard();
            SetVisibility();
        }

        /// <summary>Go back one card (clamped at the first).</summary>
        public void PreviousCard()
        {
            _cardIndex = Mathf.Max(0, _cardIndex - 1);
            RefreshCard();
            SetVisibility();
        }

        /// <summary>Toggle the persistent help overlay.</summary>
        public void ToggleHelp()
        {
            if (!allowDismiss && _helpVisible) return;
            _helpVisible = !_helpVisible;
            SetVisibility();
        }

        public static string GetCardTitle(int index) =>
            (index >= 0 && index < CardTitles.Length) ? CardTitles[index] : string.Empty;

        public static string GetCardBody(int index) =>
            (index >= 0 && index < CardBodies.Length) ? CardBodies[index] : string.Empty;

        private void Update()
        {
            // `?` is Slash+Shift; F1 is the desktop overlay's toggle key, so
            // both paths share the same gesture. Neither is router-owned.
            if (Input.GetKeyDown(KeyCode.Slash) || Input.GetKeyDown(KeyCode.F1))
            {
                ToggleHelp();
            }

            if (_onboardingVisible)
            {
                if (Input.GetKeyDown(KeyCode.N) || Input.GetKeyDown(KeyCode.Return) || Input.GetKeyDown(KeyCode.KeypadEnter))
                {
                    NextCard();
                }
                else if (Input.GetKeyDown(KeyCode.Escape) && allowDismiss)
                {
                    DismissOnboarding();
                }
            }
        }

        // ------------------------------------------------------------------
        // Construction — follows the SrdThermalLegend / SrdFlightGauges
        // pattern: a GameObject root under this transform, URP/Unlit quads
        // for backdrops, TextMesh labels with per-label materials.
        // ------------------------------------------------------------------

        private void EnsureMaterials()
        {
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) return; // null-checked at use; missing URP is a loud project error elsewhere

            _unlitWhite = new Material(sh);
            _unlitWhite.SetColor("_BaseColor", Color.white);

            _cardBackdropMaterial = new Material(sh);
            _cardBackdropMaterial.SetColor("_BaseColor", new Color(0.05f, 0.09f, 0.16f, 0.72f));

            _helpBackdropMaterial = new Material(sh);
            _helpBackdropMaterial.SetColor("_BaseColor", new Color(0.06f, 0.12f, 0.20f, 0.82f));
        }

        private void BuildCards()
        {
            if (_built) return;

            _cardRoot = new GameObject("OnboardingCards");
            _cardRoot.transform.SetParent(transform, false);
            _cardRoot.transform.localPosition = cardPosition;

            var backdrop = GameObject.CreatePrimitive(PrimitiveType.Quad);
            backdrop.name = "CardBackdrop";
            backdrop.transform.SetParent(_cardRoot.transform, false);
            var col = backdrop.GetComponent<Collider>();
            if (col != null) SrdObjectUtility.DestroyRuntimeObject(col);
            if (_cardBackdropMaterial != null)
                backdrop.GetComponent<MeshRenderer>().sharedMaterial = _cardBackdropMaterial;
            backdrop.transform.localScale = new Vector3(cardWidth, cardHeight, 1f);

            _cardTitleText = CreateLabel("CardTitle", new Vector3(0f, cardHeight * 0.34f, 0f),
                TextAnchor.MiddleCenter, 26, new Color(0.35f, 0.85f, 1f));
            _cardBodyText = CreateLabel("CardBody", new Vector3(0f, -cardHeight * 0.05f, 0f),
                TextAnchor.MiddleCenter, 18, new Color(0.88f, 0.92f, 0.97f));
            _cardPageText = CreateLabel("CardPage", new Vector3(0f, -cardHeight * 0.38f, 0f),
                TextAnchor.MiddleCenter, 15, new Color(0.55f, 0.65f, 0.78f));

            _built = true;
        }

        private void BuildHelpOverlay()
        {
            _helpRoot = new GameObject("HelpOverlay");
            _helpRoot.transform.SetParent(transform, false);
            // Anchored top-center of the volume, above the HUD header.
            _helpRoot.transform.localPosition = new Vector3(0f, 0.148f, 0.065f);

            var backdrop = GameObject.CreatePrimitive(PrimitiveType.Quad);
            backdrop.name = "HelpBackdrop";
            backdrop.transform.SetParent(_helpRoot.transform, false);
            var col = backdrop.GetComponent<Collider>();
            if (col != null) SrdObjectUtility.DestroyRuntimeObject(col);
            if (_helpBackdropMaterial != null)
                backdrop.GetComponent<MeshRenderer>().sharedMaterial = _helpBackdropMaterial;
            backdrop.transform.localScale = new Vector3(cardWidth * 0.85f, 0.045f, 1f);

            CreateLabel("HelpText", Vector3.zero, TextAnchor.MiddleCenter, 17,
                new Color(0.85f, 0.92f, 1f), _helpRoot.transform,
                "HELP: [?] / [F1] toggle  |  [N] next card  |  [Esc] dismiss  |  [T] FLIR  [I] gauges");
        }

        private TextMesh CreateLabel(string name, Vector3 localPos, TextAnchor anchor,
            int fontSize, Color color, Transform parent = null, string text = "")
        {
            var go = new GameObject(name);
            go.transform.SetParent(parent != null ? parent : _cardRoot.transform, false);
            go.transform.localPosition = localPos;

            var tm = go.AddComponent<TextMesh>();
            tm.fontSize = fontSize;
            tm.characterSize = 0.00055f;
            tm.anchor = anchor;
            tm.alignment = TextAlignment.Center;
            tm.color = color;
            tm.text = text;

            var mr = go.GetComponent<MeshRenderer>();
            if (_unlitWhite != null && mr != null)
            {
                // Per-label material instance: URP Unlit ignores the
                // TextMesh vertex colour, so colour lives in _BaseColor.
                var mat = new Material(_unlitWhite.shader);
                mat.SetTexture("_BaseMap", tm.font != null ? tm.font.material.mainTexture : null);
                mat.SetColor("_BaseColor", color);
                mr.sharedMaterial = mat;
            }
            return tm;
        }

        private void RefreshCard()
        {
            int i = Mathf.Clamp(_cardIndex, 0, CardTitles.Length - 1);
            if (_cardTitleText != null) _cardTitleText.text = CardTitles[i];
            if (_cardBodyText != null) _cardBodyText.text = CardBodies[i];
            if (_cardPageText != null)
                _cardPageText.text = string.Format("CARD {0} / {1}   —   [N] next", i + 1, CardTitles.Length);
        }

        private void SetVisibility()
        {
            if (_cardRoot != null) _cardRoot.SetActive(_onboardingVisible);
            if (_helpRoot != null) _helpRoot.SetActive(_helpVisible);
        }

        private void OnDestroy()
        {
            if (_cardBackdropMaterial != null) Destroy(_cardBackdropMaterial);
            if (_helpBackdropMaterial != null) Destroy(_helpBackdropMaterial);
            if (_unlitWhite != null) Destroy(_unlitWhite);
        }
    }
}
