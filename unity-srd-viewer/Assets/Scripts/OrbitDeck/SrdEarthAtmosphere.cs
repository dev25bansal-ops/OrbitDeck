// OrbitDeck SRD Viewer — Procedural Earth Atmosphere & LEO Horizon
//
// Generates realistic Earth orbital scenery beneath the satellite inside
// the Sony Spatial Reality Display:
//   - Procedural continental landmasses, oceans, and cloud layers
//   - Atmospheric Rayleigh limb scattering rim glow ("the thin blue line")
//   - Continuous orbital surface drift beneath the satellite (7.6 km/s LEO motion)

using UnityEngine;

namespace OrbitDeck.SrdViewer
{
    [RequireComponent(typeof(MeshRenderer))]
    public class SrdEarthAtmosphere : MonoBehaviour
    {
        [Header("Earth Generation")]
        // FIX (2026-10-20): the default was 1024, which made GenerateEarthTexture
        // allocate a 1024x512 Color32[] (2 MB) PLUS a 1024x512 Texture2D (2 MB)
        // synchronously on the main thread in Start() — a multi-MB allocation
        // spike at scene start, on a box documented as memory-critical. 512
        // quarters the Earth texture cost (0.5 MB + 0.5 MB).
        public int textureResolution = 512;
        public float orbitalDriftSpeedDegPerSec = 0.5f;

        [Header("Sub-Satellite Point (SSP) Nadir Tracking")]
        public bool trackSubSatellitePoint = true;
        [SerializeField] private SrdSatelliteRenderer satelliteRenderer;
        [SerializeField] private SrdConnection connection;

        // ---- Sub-satellite-point (SSP) tracking math (pure, testable) --------
        //
        // Geographic (lat, lon) -> unit direction in the Earth's UNROTATED local
        // frame, where +Y is the north pole, +X is the prime meridian at the
        // equator, and +Z is 90deg E at the equator:
        //     x = cos(lat) cos(lon),  y = sin(lat),  z = cos(lat) sin(lon).
        // This is the SAME mapping GenerateEarthTexture uses to place its noise,
        // so the continents and the SSP tracking share one source of truth.
        public static Vector3 SurfaceDirectionRad(float latRad, float lonRad)
        {
            float c = Mathf.Cos(latRad);
            return new Vector3(c * Mathf.Cos(lonRad), Mathf.Sin(latRad), c * Mathf.Sin(lonRad));
        }

        public static Vector3 SurfaceDirectionDeg(float latDeg, float lonDeg)
            => SurfaceDirectionRad(latDeg * Mathf.Deg2Rad, lonDeg * Mathf.Deg2Rad);

        // The minimal rotation that carries the surface point at (lat, lon) to
        // +Y (the nadir direction, toward the satellite hovering directly above
        // the SSP). Correct by construction: FromToRotation(surfaceDir, up) *
        // surfaceDir == up. Clamps lat so the poles (where the direction is
        // parallel to +Y and FromToRotation is degenerate) don't produce NaN.
        public static Quaternion TrackingRotationDeg(float latDeg, float lonDeg)
        {
            float lat = Mathf.Clamp(latDeg, -89.5f, 89.5f);
            return Quaternion.FromToRotation(SurfaceDirectionDeg(lat, lonDeg), Vector3.up);
        }

        [Header("Colors")]
        public Color oceanDeep = new Color(0.035f, 0.13f, 0.35f, 1f);
        public Color oceanShallow = new Color(0.06f, 0.32f, 0.55f, 1f);
        public Color continentBase = new Color(0.16f, 0.34f, 0.16f, 1f);
        public Color continentHigh = new Color(0.45f, 0.40f, 0.24f, 1f);
        public Color cloudColor = new Color(0.95f, 0.98f, 1.0f, 0.75f);
        public Color atmosphereGlowColor = new Color(0.4f, 0.78f, 1.0f, 0.65f);

        private Texture2D _earthTexture;
        private Texture2D _cloudTexture;
        private Material _earthMaterial;
        private Material _cloudMaterial;
        private GameObject _atmosphereGlowShell;
        private GameObject _cloudLayerShell;

        private void Awake()
        {
            if (satelliteRenderer == null) satelliteRenderer = UnityEngine.Object.FindAnyObjectByType<SrdSatelliteRenderer>();
            if (connection == null && satelliteRenderer != null) connection = satelliteRenderer.connection;
            if (connection == null) connection = UnityEngine.Object.FindAnyObjectByType<SrdConnection>();
        }

        private void Start()
        {
            GenerateEarthTexture();
            CreateAtmosphereLimb();
            CreateCloudLayer();
        }

        private void Update()
        {
            var s = satelliteRenderer != null ? satelliteRenderer.CurrentDisplayedState : null;

            if (trackSubSatellitePoint && s != null && !float.IsNaN(s.latitudeDeg) && !float.IsNaN(s.longitudeDeg))
            {
                // Align Earth rotation so the sub-satellite point (latitudeDeg,
                // longitudeDeg) rotates to +Y — the nadir direction, directly
                // under the spacecraft. Correct-by-construction via
                // FromToRotation (proven by SrdEarthAtmosphereTests), not a
                // hand-tuned Euler guess. Slerp for smooth ground-track motion.
                Quaternion targetRot = TrackingRotationDeg(s.latitudeDeg, s.longitudeDeg);
                transform.rotation = Quaternion.Slerp(transform.rotation, targetRot, Time.deltaTime * 2.5f);
            }
            else
            {
                // Fallback continuous orbital drift
                transform.Rotate(Vector3.up, orbitalDriftSpeedDegPerSec * Time.deltaTime, Space.Self);
            }

            // Differential atmospheric cloud drift
            if (_cloudLayerShell != null)
            {
                _cloudLayerShell.transform.Rotate(Vector3.up, 0.2f * Time.deltaTime, Space.Self);
            }
        }

        private void GenerateEarthTexture()
        {
            // FIX (2026-10-20): the texture was generated PER COMPONENT
            // INSTANCE, so two Earth objects each allocated a duplicate
            // 2 MB texture (plus a 2 MB Color[] working buffer). The texture
            // is IDENTICAL for identical parameters, so it is generated ONCE
            // and shared, with a reference count so the last user releases it.
            string key = TextureCacheKey();
            _earthTexture = AcquireEarthTexture(key);
            if (_earthTexture == null) return;

            // Apply texture to renderer material
            var mr = GetComponent<MeshRenderer>();
            var sh = Shader.Find("Universal Render Pipeline/Lit");
            if (sh == null) sh = Shader.Find("Standard");

            _earthMaterial = new Material(sh);
            _earthMaterial.SetTexture("_BaseMap", _earthTexture);
            _earthMaterial.SetColor("_BaseColor", Color.white);
            _earthMaterial.SetFloat("_Smoothness", 0.45f); // Specular ocean reflections
            mr.sharedMaterial = _earthMaterial;
        }

        // ---- shared (static) Earth texture cache ----------------------------
        //
        // The generated Earth albedo is a pure function of (textureResolution,
        // the four terrain/cloud colours) — it does not depend on the
        // instance. Generating it per instance meant two Earth objects each
        // allocated a duplicate multi-megabyte texture. Cache it statically and
        // reference-count it so the LAST user releases it.
        private static readonly System.Collections.Generic.Dictionary<string, Texture2D> s_earthTextures =
            new System.Collections.Generic.Dictionary<string, Texture2D>();
        private static readonly System.Collections.Generic.Dictionary<string, int> s_earthTextureRefs =
            new System.Collections.Generic.Dictionary<string, int>();
        private string _earthTextureKey;

        private string TextureCacheKey()
            => textureResolution + "|" + ColorKey(oceanDeep) + "|" + ColorKey(oceanShallow) + "|" +
               ColorKey(continentBase) + "|" + ColorKey(continentHigh) + "|" + ColorKey(cloudColor);

        private static string ColorKey(Color c)
            => ((int)(c.r * 255) & 0xFF).ToString("X2") + ((int)(c.g * 255) & 0xFF).ToString("X2") +
               ((int)(c.b * 255) & 0xFF).ToString("X2") + ((int)(c.a * 255) & 0xFF).ToString("X2");

        private Texture2D AcquireEarthTexture(string key)
        {
            _earthTextureKey = key;
            if (!s_earthTextures.TryGetValue(key, out var tex) || tex == null)
            {
                tex = BuildEarthTexture();
                if (tex == null) return null;
                tex.name = "SrdEarthTexture_" + key;
                // Never serialize the shared cache into a scene or a build.
                tex.hideFlags = HideFlags.HideAndDontSave;
                s_earthTextures[key] = tex;
                s_earthTextureRefs[key] = 0;
            }
            s_earthTextureRefs[key] = s_earthTextureRefs[key] + 1;
            return tex;
        }

        private void ReleaseEarthTexture()
        {
            if (string.IsNullOrEmpty(_earthTextureKey)) return;
            if (s_earthTextureRefs.TryGetValue(_earthTextureKey, out int refs))
            {
                refs--;
                if (refs <= 0)
                {
                    s_earthTextureRefs.Remove(_earthTextureKey);
                    if (s_earthTextures.TryGetValue(_earthTextureKey, out var tex) && tex != null)
                    {
                        if (Application.isPlaying) Destroy(tex); else DestroyImmediate(tex);
                    }
                    s_earthTextures.Remove(_earthTextureKey);
                }
                else
                {
                    s_earthTextureRefs[_earthTextureKey] = refs;
                }
            }
            _earthTextureKey = null;
            _earthTexture = null;
        }

        // Build the Earth albedo texture. Pure w.r.t. the instance (reads only
        // the resolution and the colour fields) — hence the static cache.
        private Texture2D BuildEarthTexture()
        {
            var texture = new Texture2D(textureResolution, textureResolution / 2, TextureFormat.RGBA32, true);
            texture.wrapMode = TextureWrapMode.Repeat;
            texture.filterMode = FilterMode.Bilinear;

            int width = texture.width;
            int height = texture.height;
            var pixels = new Color[width * height];

            for (int y = 0; y < height; y++)
            {
                float v = (float)y / height;
                float lat = (v - 0.5f) * Mathf.PI; // -pi/2 to pi/2

                for (int x = 0; x < width; x++)
                {
                    float u = (float)x / width;
                    float lon = u * 2f * Mathf.PI; // 0 to 2pi

                    // 3D coordinates on sphere for seamless Perlin noise
                    float nx = Mathf.Cos(lat) * Mathf.Cos(lon);
                    float ny = Mathf.Sin(lat);
                    float nz = Mathf.Cos(lat) * Mathf.Sin(lon);

                    // Multi-octave continent noise
                    float continentNoise = Mathf.PerlinNoise(nx * 1.5f + 10f, ny * 1.5f + 10f) * 0.65f
                                         + Mathf.PerlinNoise(nx * 3.5f + 20f, ny * 3.5f + 20f) * 0.25f
                                         + Mathf.PerlinNoise(nx * 7.0f + 30f, ny * 7.0f + 30f) * 0.10f;

                    // Cloud noise
                    float cloudNoise = Mathf.PerlinNoise(nx * 2.8f + 50f, nz * 2.8f + 50f) * 0.6f
                                     + Mathf.PerlinNoise(nx * 6.0f + 60f, nz * 6.0f + 60f) * 0.4f;

                    Color baseCol;
                    if (continentNoise > 0.52f)
                    {
                        // Land
                        float landElev = Mathf.Clamp01((continentNoise - 0.52f) / 0.35f);
                        baseCol = Color.Lerp(continentBase, continentHigh, landElev);
                    }
                    else
                    {
                        // Ocean
                        float oceanDepth = Mathf.Clamp01(continentNoise / 0.52f);
                        baseCol = Color.Lerp(oceanDeep, oceanShallow, oceanDepth);
                    }

                    // Blend clouds
                    if (cloudNoise > 0.55f)
                    {
                        float cloudAlpha = Mathf.Clamp01((cloudNoise - 0.55f) / 0.35f) * cloudColor.a;
                        baseCol = Color.Lerp(baseCol, cloudColor, cloudAlpha);
                    }

                    // Polar ice caps
                    float absLat = Mathf.Abs(lat);
                    if (absLat > 1.25f) // near poles
                    {
                        float iceAlpha = Mathf.Clamp01((absLat - 1.25f) / 0.3f);
                        baseCol = Color.Lerp(baseCol, Color.white, iceAlpha * 0.9f);
                    }

                    pixels[y * width + x] = baseCol;
                }
            }

            texture.SetPixels(pixels);
            texture.Apply(true);
            return texture;
        }

        private void CreateAtmosphereLimb()
        {
            // Outer translucent shell with Rayleigh rim scattering
            _atmosphereGlowShell = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            _atmosphereGlowShell.name = "Atmosphere_LimbGlow";
            _atmosphereGlowShell.transform.SetParent(transform, false);
            _atmosphereGlowShell.transform.localPosition = Vector3.zero;
            _atmosphereGlowShell.transform.localScale = Vector3.one * 1.025f; // 2.5% larger than Earth

            var col = _atmosphereGlowShell.GetComponent<Collider>();
            // FIX (2026-10-20): DestroyImmediate is EDIT-MODE-only; use the
            // runtime-safe helper instead.
            if (col != null) SrdObjectUtility.DestroyRuntimeObject(col);

            var mr = _atmosphereGlowShell.GetComponent<MeshRenderer>();
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) sh = Shader.Find("Sprites/Default");

            var atmoMat = new Material(sh);
            atmoMat.SetColor("_BaseColor", atmosphereGlowColor);
            atmoMat.SetColor("_Color", atmosphereGlowColor);

            // Translucent rendering
            atmoMat.SetFloat("_Surface", 1f); // Transparent
            atmoMat.SetFloat("_Blend", 0f);   // Alpha
            atmoMat.SetInt("_SrcBlend", (int)UnityEngine.Rendering.BlendMode.SrcAlpha);
            atmoMat.SetInt("_DstBlend", (int)UnityEngine.Rendering.BlendMode.OneMinusSrcAlpha);
            atmoMat.SetInt("_ZWrite", 0);
            atmoMat.renderQueue = 3050;

            mr.sharedMaterial = atmoMat;
        }

        private void CreateCloudLayer()
        {
            _cloudLayerShell = GameObject.CreatePrimitive(PrimitiveType.Sphere);
            _cloudLayerShell.name = "Atmosphere_CloudDeck";
            _cloudLayerShell.transform.SetParent(transform, false);
            _cloudLayerShell.transform.localPosition = Vector3.zero;
            _cloudLayerShell.transform.localScale = Vector3.one * 1.012f; // 1.2% above Earth surface

            var col = _cloudLayerShell.GetComponent<Collider>();
            // FIX (2026-10-20): DestroyImmediate is EDIT-MODE-only; use the
            // runtime-safe helper instead.
            if (col != null) SrdObjectUtility.DestroyRuntimeObject(col);

            // FIX (2026-10-20): the cloud deck was generated at textureResolution/2
            // x textureResolution/4 — a SECOND multi-megabyte texture + working
            // array allocated synchronously in Start() (another 512 KB array at
            // the old 1024 default). The cloud deck is a low-frequency alpha
            // mask seen through a translucent shell, so it does not need half
            // the Earth texture's resolution. Generate it at a quarter of the
            // Earth texture's width.
            int width = Mathf.Max(64, textureResolution / 4);
            int height = Mathf.Max(32, textureResolution / 8);
            _cloudTexture = new Texture2D(width, height, TextureFormat.RGBA32, true);
            _cloudTexture.wrapMode = TextureWrapMode.Repeat;
            _cloudTexture.filterMode = FilterMode.Bilinear;

            var pixels = new Color[width * height];
            for (int y = 0; y < height; y++)
            {
                float v = (float)y / height;
                float lat = (v - 0.5f) * Mathf.PI;
                for (int x = 0; x < width; x++)
                {
                    float u = (float)x / width;
                    float lon = u * 2f * Mathf.PI;

                    float nx = Mathf.Cos(lat) * Mathf.Cos(lon);
                    float ny = Mathf.Sin(lat);
                    float nz = Mathf.Cos(lat) * Mathf.Sin(lon);

                    float swirl = Mathf.PerlinNoise(nx * 3.5f + 80f, ny * 3.5f + 80f) * 0.7f
                                + Mathf.PerlinNoise(nx * 7.0f + 90f, nz * 7.0f + 90f) * 0.3f;

                    float alpha = swirl > 0.54f ? Mathf.Clamp01((swirl - 0.54f) / 0.3f) * 0.65f : 0f;
                    pixels[y * width + x] = new Color(1f, 1f, 1f, alpha);
                }
            }
            _cloudTexture.SetPixels(pixels);
            _cloudTexture.Apply(true);

            var mr = _cloudLayerShell.GetComponent<MeshRenderer>();
            var sh = Shader.Find("Universal Render Pipeline/Unlit");
            if (sh == null) sh = Shader.Find("Sprites/Default");

            _cloudMaterial = new Material(sh);
            _cloudMaterial.SetTexture("_BaseMap", _cloudTexture);
            _cloudMaterial.SetColor("_BaseColor", Color.white);
            _cloudMaterial.SetFloat("_Surface", 1f); // Transparent
            _cloudMaterial.SetFloat("_Blend", 0f);
            _cloudMaterial.SetInt("_SrcBlend", (int)UnityEngine.Rendering.BlendMode.SrcAlpha);
            _cloudMaterial.SetInt("_DstBlend", (int)UnityEngine.Rendering.BlendMode.OneMinusSrcAlpha);
            _cloudMaterial.SetInt("_ZWrite", 0);
            _cloudMaterial.renderQueue = 3040;

            mr.sharedMaterial = _cloudMaterial;
        }

        private void OnDestroy()
        {
            // The Earth texture is SHARED (static cache) — release our
            // reference instead of destroying it out from under other users.
            ReleaseEarthTexture();
            if (_earthMaterial != null) Destroy(_earthMaterial);
            if (_cloudTexture != null) Destroy(_cloudTexture);
            if (_cloudMaterial != null) Destroy(_cloudMaterial);
        }
    }
}
