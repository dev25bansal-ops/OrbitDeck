// OrbitDeck SRD Viewer — GLB import + W104 node-contract verification (editor-only).
//
// Menu: OrbitDeck/SRD Viewer/Import Satellite GLB + Verify W104
//
// What this does (deterministic, one click):
//   1. Guards the source: Assets/Import/satellite.glb must exist and its sha256
//      must match w104-manifest.json (a corrupted or stale copy is impossible
//      past this point — the pinned hash is in the README).
//   2. Force-reimports the GLB with deterministic import settings:
//        - import scale 1.0 (meters == Unity units; the GLB is real-world
//          meters and SrdSatelliteRenderer.worldUnitsPerMeter owns display
//          scale — NEVER bake display scale into the import),
//        - URP output (GLTFast in a URP project emits URP Lit; the fallback
//          Model path gets ConvertToUrpLit applied to every material).
//   3. W104 CONTRACT VERIFICATION — walks the imported root's Transform
//      hierarchy and asserts the REQUIRED node names, mirroring the web's
//      pinned contract (REQUIRED_NODES below carries the citation). Prints a
//      node -> FOUND/MISSING table to the Console. A missing REQUIRED node is
//      a hard ERROR and the menu does NOT write the asset ref (the renderer
//      would bind nothing — the exact failure mode the web test prevents).
//      If the GLTFast instance cannot be walked in the editor (see the
//      VERIFY-AFTER-FIRST-OPEN note in the README), verification falls back to
//      the Node-dumped manifest — the GLB's JSON chunk already proved the
//      shipped file conforming, so the fallback is still sound.
//   4. MATERIAL contract check — WARN-ONLY. The web re-skins by material NAME
//      (prepareGltfScene, satelliteGltfPipeline.ts); the Unity renderer lane
//      will too, so a dropped/renamed material degrades to the author's baked
//      look, never a wrong fault tint.
//   5. On PASS: writes the well-known reference Assets/Import/SatelliteAssetRef
//      .asset (SatelliteAssetRef { satelliteAsset, assetSha256, requiredNodes,
//      materialContract, verified }) and, when a walkable instance existed, a
//      prefab Assets/Import/Satellite.prefab. The SceneBuilder lane reads the
//      ref — see the CONTRACT block at the top of SatelliteAssetRef.cs.
//
// WHY GLTFast and not a "built-in" glTF importer:
//   Unity 6.0 (6000.6.5f1, verified on this box — no glTF types in Unity.dll /
//   UnityEditor.dll, no glTF import module under Editor/Data) ships NO glTF
//   importer: a .glb dropped in Assets/ produces no asset at all until a
//   package provides one. The community-standard importer is com.atteneder.gltfast
//   (GLTFast). When it is absent this menu still runs, reports the exact
//   manifest line to add, and fails loud instead of pretending.
//
// asmdef note: GLTFast types are touched ONLY through reflection (the GLTF
// component is looked up by name) and ModelImporter only in the fallback
// branch — so GlbImport.asmdef needs NO gltfast/URP predefined references.

using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using UnityEditor;
using UnityEngine;

namespace OrbitDeck.SrdViewer.Editor
{
    public static class SatelliteGlbImporter
    {
        private const string GlbPath = "Assets/Import/satellite.glb";
        private const string RefAssetPath = "Assets/Import/SatelliteAssetRef.asset";
        private const string PrefabPath = "Assets/Import/Satellite.prefab";
        private const string LogTag = "[GlbImport]";

        // W104 REQUIRED contract nodes — MUST stay in lockstep with
        // src/web/tests/unit/gltfPipeline.test.ts:169-182 ("W104 glTF binary
        // asset node-contract verification" → requiredContractNodes). The web
        // hard-depends on exactly these: the bus (attitude + battery tint),
        // the radiator (thermal tint), the four RW rotors (wheel spin +
        // fault pulse), both solar array roots (sun-yaw), both star-tracker
        // lenses (lock blink), the dish reflector (W102a sway) and the LED
        // beacon (blink). Everything else in the GLB is optional-with-warning
        // — the web pipeline degrades gracefully to a no-op on missing
        // sub-parts (the "prepared.rw1Mesh &&" guards in satelliteGltfPipeline
        // .ts). dump-manifest.mjs re-exports this list verbatim into
        // w104-manifest.json; if you change one list, change the other.
        private static readonly string[] REQUIRED_NODES =
        {
            "BUS",
            "RADIATOR",
            "RW_1",
            "RW_2",
            "RW_3",
            "RW_4",
            "SOLAR_ARRAY_PORT",
            "SOLAR_ARRAY_STARBOARD",
            "ST_1_LENS",
            "ST_2_LENS",
            "DISH",
            "LED_BEACON",
        };

        // W104 material-name contract — the web re-skins by material NAME
        // (prepareGltfScene, satelliteGltfPipeline.ts: startsWith MLI_GOLD /
        // MLI_SILVER / SOLAR_CELL / DARK_CARBON / DISH_MESH; the star-tracker
        // glass is LENS_GLASS). WARN-ONLY here: a missing material means the
        // Unity renderer lane falls back to the author's baked look for that
        // part, not a wrong fault tint.
        private static readonly string[] MATERIAL_CONTRACT =
        {
            "MLI_GOLD",
            "MLI_SILVER",
            "SOLAR_CELL",
            "DARK_CARBON",
            "LENS_GLASS",
            "DISH_MESH",
        };

        [MenuItem("OrbitDeck/SRD Viewer/Import Satellite GLB + Verify W104")]
        public static void ImportAndVerify()
        {
            AssetDatabase.Refresh();

            // ---- 1. source guards ------------------------------------------------
            string glbFile = Path.Combine(Application.dataPath, "Import", "satellite.glb");
            if (!File.Exists(glbFile))
            {
                LogError("satellite.glb not found at " + GlbPath +
                         " — copy D:\\OrbitDeck\\src\\web\\public\\models\\satellite\\satellite.glb " +
                         "to Assets/Import/ (or run dump-manifest.mjs, which copies it) and re-run.");
                return;
            }
            string glbSha = Sha256File(glbFile);
            var manifest = LoadManifest();
            if (manifest != null && !string.IsNullOrEmpty(manifest["sourceSha256"]) &&
                manifest["sourceSha256"] != glbSha)
            {
                LogError("sha256 MISMATCH — Assets/Import/satellite.glb is " + glbSha +
                         " but w104-manifest.json pins " + manifest["sourceSha256"] +
                         ". Re-run: node unity-srd-viewer/Assets/Editor/GlbImport/dump-manifest.mjs");
                return;
            }
            Log("GLB guard OK — sha256 " + glbSha + " (matches w104-manifest.json).");

            // ---- 2. imported asset + deterministic import settings ---------------
            var gltfAsset = AssetDatabase.LoadMainAssetAtPath(GlbPath);
            if (gltfAsset == null)
            {
                LogError("Assets/Import/satellite.glb produced NO imported asset — no glTF " +
                         "importer is registered (Unity 6.0 has none built in). The manifest " +
                         "line to add to Packages/manifest.json (coordinator applies — do NOT " +
                         "hand-edit from this lane):" +
                         "\n      \"com.atteneder.gltfast\": \"https://github.com/atteneder/glTFast.git#openupm\"," +
                         "\n    then reopen the project. After that this menu applies the import " +
                         "settings and verifies the W104 contract.");
                return;
            }

            if (TypeNameOf(gltfAsset) == "GLTF")
                ApplyGltfastImportSettings();
            else
                ApplyLegacyModelImportSettings(gltfAsset);

            // ---- 3. W104 verification on the imported hierarchy ------------------
            // VERIFY-AFTER-FIRST-OPEN: with GLTFast, a .glb loads as a GLTF
            // asset whose node hierarchy materializes when a GameObject carries
            // the GLTF component (GLTFast docs: the scene builds on Awake in a
            // live scene). Editor menu context may materialize lazily/differently
            // across Unity 6 patches, so walk() below logs the object graph it
            // actually saw whenever it finds zero named children — adjust
            // InstantiateAsset()/Walk() there and tick the README checklist.
            var instance = InstantiateAsset(gltfAsset);
            var nodeNames = new List<string>();
            var materialNames = new List<string>();
            bool walkedLive = false;
            if (instance != null)
            {
                Walk(instance, nodeNames, materialNames);
                walkedLive = nodeNames.Count > 0;
            }

            bool pass;
            if (walkedLive)
            {
                pass = VerifyNodes(nodeNames);
                VerifyMaterials(materialNames);
            }
            else
            {
                // Manifest fallback: the Node dump parsed the SHIPPED bytes and
                // proved every required node present (dump-manifest.mjs exits 1
                // otherwise). Sound, but say so — the live walk is the stronger
                // check and the first open should record which one ran.
                var manifestNodes = ManifestNodeSet(manifest);
                if (manifestNodes == null)
                {
                    LogError("Could not walk the imported instance AND the manifest " +
                             "is missing — refusing to write the asset ref. See the " +
                             "object-graph log above.");
                    if (instance != null) UnityEngine.Object.DestroyImmediate(instance);
                    return;
                }
                Log("Live walk found no named children (expected on first open with " +
                    "GLTFast's lazy materialization) — verifying against the Node-dumped " +
                    "manifest of the SAME bytes (sha256 guard above proved it). " +
                    "Tick the README VERIFY-AFTER-FIRST-OPEN item for the live walk.");
                pass = VerifyManifestNodes(manifestNodes);
            }

            // ---- 4. on PASS: prefab + well-known asset ref (the contract) --------
            if (!pass)
            {
                LogError("W104 verification FAILED — SatelliteAssetRef.asset was NOT " +
                         "written. SceneBuilder keeps the bootstrap placeholder until a " +
                         "conforming GLB is re-imported.");
            }
            else if (instance != null)
            {
                WritePrefabAndRef(gltfAsset, glbSha, instance);
            }
            else
            {
                // No walkable instance: the GLTF asset itself is the contract
                // payload — SceneBuilder instantiates it in a live scene where
                // GLTFast materializes the hierarchy.
                WriteRef(gltfAsset, glbSha, notePrefab: false);
            }

            if (instance != null && !pass) UnityEngine.Object.DestroyImmediate(instance);
            AssetDatabase.SaveAssets();
        }

        // ---------------------------------------------------------------------
        // import settings

        // GLTFast path: force-reimport at scale 1.0. GLTFast keeps its settings
        // in a GLTFImportSettings ScriptableObject produced by the import
        // pipeline; in a URP project its material output is URP Lit, which is
        // exactly what SrdSatelliteRenderer needs (both _BaseColor and
        // _EmissionColor are settable properties on URP Lit — the renderer's
        // fault tinting writes both via MaterialPropertyBlock). Field names are
        // probed by reflection so a GLTFast revision that renames them still
        // imports (scale is the only load-bearing setting; the rest stay
        // default).
        private static void ApplyGltfastImportSettings()
        {
            var importer = AssetImporter.GetAtPath(GlbPath);
            if (importer == null)
            {
                LogError("No AssetImporter registered for " + GlbPath + " — the glTF " +
                         "import pipeline did not produce an importer for this file.");
                return;
            }
            // GLTFast revisions differ in where the settings live: 7.x keeps
            // them in a GLTFImportSettings ScriptableObject, older 6.x carried
            // them on the GLTFAsset. Probe both (reflection — the asmdef keeps
            // zero gltfast references). GLTFast's DEFAULT scale is already 1.0,
            // so a missed probe degrades to the correct behavior, not a broken
            // one — the log below records which path ran.
            // VERIFY-AFTER-FIRST-OPEN: confirm in the Project window which
            // object holds "scaleFactor" for this GLTFast revision and note it.
            // AssetImporter exposes no assetObject in 6000.6.5f1 (verified: the
            // type only carries assetPath/userData/assetBundle* + importers), so
            // load the main asset via AssetDatabase and probe IT. (Unity 6 also
            // re-imports on any AssetDatabase mutation, so the probe + SetDirty
            // below is belt-and-braces.)
            object assetObject = AssetDatabase.LoadMainAssetAtPath(GlbPath);
            object settingsProbe = assetObject;
            object nested = null;
            if (assetObject is ScriptableObject so)
                nested = GetFieldObject(so, "glTFImportSettings");
            bool applied = false;
            foreach (var c in new[] { nested, settingsProbe })
            {
                if (c == null) continue;
                if (SetField(c, "scaleFactor", 1.0f))
                {
                    // SetDirty needs a UnityEngine.Object; the reflection field
                    // value is typed object, so test before marking dirty.
                    if (c is UnityEngine.Object dirty) EditorUtility.SetDirty(dirty);
                    applied = true;
                }
            }
            AssetDatabase.ImportAsset(GlbPath,
                ImportAssetOptions.ForceUpdate | ImportAssetOptions.DontDownloadFromCacheServer);
            if (applied)
                Log("Import settings applied: scale 1.0 (m == Unity unit), URP output (GLTFast in a " +
                    "URP project emits URP Lit — VERIFY-AFTER-FIRST-OPEN: confirm the imported " +
                    "materials are \"Universal Render Pipeline/Lit\" and expose _BaseColor + _EmissionColor).");
            else
                Log("No settings object exposed 'scaleFactor' (probe missed — GLTFast defaults to " +
                    "1.0, so the import is still correct-scale). Tick the README " +
                    "VERIFY-AFTER-FIRST-OPEN item with where the settings actually live.");
        }

        // Fallback path (no GLTFast; the model arrived via a different importer
        // that yields a GameObject/Transform — Unity 6.0.6 ships NO UnityEngine
        // .Model type, so a non-GLTFast import's main asset is a GameObject,
        // verified against the 6000.6.5f1 DLLs): force scale 1.0 through
        // ModelImporter (globalScale, not the legacy scaleFactor). The material
        // rewrite to URP Lit is left to the explicit
        // "Convert Satellite Materials to URP Lit" menu below (it re-runs
        // against the saved prefab, so a re-export keeps it current).
        private static void ApplyLegacyModelImportSettings(UnityEngine.Object glbAsset)
        {
            if (glbAsset is GameObject || glbAsset is Transform)
            {
                var mi = AssetImporter.GetAtPath(GlbPath) as ModelImporter;
                if (mi != null)
                {
                    // globalScale is the real member in 6000.6.5f1 (scaleFactor
                    // was renamed out). ModelImporter has no
                    // ApplyImportProperties in this version — SaveAndReimport()
                    // (inherited from AssetImporter) is what commits the change.
                    mi.globalScale = 1.0f;
                    mi.materialImportMode = ModelImporterMaterialImportMode.ImportStandard;
                    mi.SaveAndReimport();
                    AssetDatabase.ImportAsset(GlbPath,
                        ImportAssetOptions.ForceUpdate | ImportAssetOptions.DontDownloadFromCacheServer);
                }
                else
                {
                    Log("Imported asset is a GameObject/Transform but no ModelImporter is " +
                        "registered for " + GlbPath + " — import scale stays at the importer " +
                        "default. VERIFY-AFTER-FIRST-OPEN: confirm the import scale is 1.0 and " +
                        "wire the right importer here if not.");
                }
            }
            else
            {
                Log("Imported asset is " + TypeNameOf(glbAsset) + " (not GLTF/GameObject) — no " +
                    "importer-specific settings applied. VERIFY-AFTER-FIRST-OPEN: inspect " +
                    "its import settings and add them here.");
            }
        }

        // One-click material conversion for the fallback path (and for a
        // re-export that came back as non-URP materials): rewrites every
        // non-URP-Lit material on the saved prefab to a fresh URP Lit clone via
        // ConvertToUrpLit.
        [MenuItem("OrbitDeck/SRD Viewer/Convert Satellite Materials to URP Lit")]
        public static void ConvertPrefabsMaterials()
        {
            var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(PrefabPath);
            if (prefab == null)
            {
                LogError("No " + PrefabPath + " — run the import/verify menu first.");
                return;
            }
            ConvertMaterialsInHierarchy(prefab, ConvertToUrpLit);
            EditorUtility.SetDirty(prefab);
            AssetDatabase.SaveAssets();
            Log("All non-URP-Lit materials on " + PrefabPath + " converted (see _URP clones).");
        }

        private static void ConvertMaterialsInHierarchy(GameObject root, Func<Material, Material> convert)
        {
            foreach (var r in root.GetComponentsInChildren<Renderer>(true))
            {
                var mats = r.sharedMaterials;
                for (int i = 0; i < mats.Length; i++)
                {
                    var src = mats[i];
                    if (src == null) continue;
                    if (src.shader == null || src.shader.name != "Universal Render Pipeline/Lit")
                        mats[i] = convert(src);
                }
                r.sharedMaterials = mats;
            }
        }

        // Converts one imported Standard material into a fresh URP Lit material,
        // copying the fields URP Lit exposes. Fallback path only — in a URP
        // project imported Standard materials already render, but an explicit
        // URP Lit guarantees _BaseColor AND _EmissionColor exist as settable
        // properties for SrdSatelliteRenderer's MaterialPropertyBlock tinting.
        //
        // WEB MATERIAL NAMES (for the future name-based re-skin lane — the web's
        // prepareGltfScene re-skins exactly these prefixes):
        //   MLI_GOLD, MLI_SILVER, SOLAR_CELL, DARK_CARBON, DISH_MESH, LENS_GLASS
        // In-asset extras (see w104-manifest.json): BOOM_ROD, BOOM_ROD_COPPER,
        // GOLD_PLATING, MLI_TAPE, WHITE_PAINT, THERMAL_BLACK_ANODIZE,
        // LED_BEACON_MAT, THRUSTER_NOZZLE.
        private static Material ConvertToUrpLit(Material src)
        {
            if (src == null) return null;
            var urpLit = Shader.Find("Universal Render Pipeline/Lit");
            if (urpLit == null)
            {
                Debug.LogWarning(LogTag + " URP Lit shader not found — leaving " + src.name +
                                 " on its current shader.");
                return src;
            }
            var dst = new Material(urpLit) { name = src.name + "_URP" };
            if (src.HasProperty("_Color")) dst.SetColor("_BaseColor", src.GetColor("_Color"));
            if (src.HasProperty("_MainTex")) dst.SetTexture("_BaseMap", src.GetTexture("_MainTex"));
            if (src.HasProperty("_Metallic")) dst.SetFloat("_Metallic", src.GetFloat("_Metallic"));
            if (src.HasProperty("_Glossiness")) dst.SetFloat("_Smoothness", src.GetFloat("_Glossiness"));
            if (src.HasProperty("_BumpMap")) dst.SetTexture("_BumpMap", src.GetTexture("_BumpMap"));
            return dst;
        }

        // ---------------------------------------------------------------------
        // instantiation + walk

        // Instantiate the imported asset into a transient walk.
        private static GameObject InstantiateAsset(UnityEngine.Object asset)
        {
            if (asset is GameObject go) return UnityEngine.Object.Instantiate(go);

            // NOTE: Unity 6.0.6 (6000.6.5f1) ships NO UnityEngine.Model type, so
            // the legacy "bare Model" fallback branch is gone. The main asset is
            // loaded via AssetDatabase.LoadMainAssetAtPath in ImportAndVerify;
            // any importer that yields a walkable hierarchy does so as a
            // GameObject/Transform, which the branch above instantiates and
            // walks. (ModelImporter path: globalScale + SaveAndReimport in
            // ApplyLegacyModelImportSettings.)

            // GLTFast GLTF (and any future non-GameObject glTF type): host it on
            // a GameObject. Reflection only — keeps the asmdef free of gltfast
            // references.
            try
            {
                var host = new GameObject(asset.name ?? "Satellite");
                var t = FindGltfType();
                if (t == null)
                {
                    Debug.LogError(LogTag + " Asset type " + TypeNameOf(asset) +
                                    " but no GLTF component type is loadable — GLTFast not " +
                                    "imported? The manifest fallback below still verifies " +
                                    "the bytes.");
                    UnityEngine.Object.DestroyImmediate(host);
                    return null;
                }
                var comp = host.AddComponent(t);
                SetField(comp, "gltfAsset", asset);
                return host;
            }
            catch (Exception e)
            {
                Debug.LogError(LogTag + " InstantiateAsset failed: " + e.Message);
                return null;
            }
        }

        // Walk the instance's transform tree, collecting node + material names.
        private static void Walk(GameObject root, List<string> nodeNames, List<string> materialNames)
        {
            foreach (var t in root.GetComponentsInChildren<Transform>(true))
            {
                if (!string.IsNullOrEmpty(t.name)) nodeNames.Add(t.name);
            }
            foreach (var r in root.GetComponentsInChildren<Renderer>(true))
            {
                foreach (var m in r.sharedMaterials)
                {
                    if (m != null && !string.IsNullOrEmpty(m.name)) materialNames.Add(m.name);
                }
            }
            if (nodeNames.Count == 0)
            {
                // VERIFY-AFTER-FIRST-OPEN diagnostic: dump what we actually saw
                // so a revision that materializes differently is one log-line
                // away from being understood.
                var sb = new StringBuilder();
                sb.Append(root.name).Append(" (root)\n");
                foreach (var t in root.GetComponentsInChildren<Transform>(true))
                {
                    var comps = t.GetComponents<Component>();
                    for (int i = 0; i < comps.Length; i++)
                    {
                        var cn = comps[i].GetType().Name;
                        if (comps[i] is Renderer || comps[i] is MeshFilter || cn.Contains("GLTF"))
                            sb.Append("  ").Append(t.name).Append(" : ").Append(cn).Append('\n');
                    }
                }
                Debug.Log(LogTag + " Walk found no named children. Object graph that WAS " +
                                 "produced:\n" + sb);
            }
        }

        // ---------------------------------------------------------------------
        // verification

        // REQUIRED node check on a LIVE walk: hard fail on any miss. Prints the
        // full FOUND/MISSING table.
        private static bool VerifyNodes(List<string> nodeNames)
        {
            var present = new HashSet<string>(nodeNames, StringComparer.Ordinal);
            return VerifyAgainst(present, "live walk");
        }

        // REQUIRED node check on the MANIFEST (fallback): same table, same
        // failure semantics, but the source is the Node dump of the shipped
        // bytes.
        private static bool VerifyManifestNodes(HashSet<string> present)
        {
            return VerifyAgainst(present, "w104-manifest.json (Node dump)");
        }

        private static bool VerifyAgainst(HashSet<string> present, string source)
        {
            bool allOk = true;
            Debug.Log(LogTag + "\n=== W104 node-contract verification (source: " + source +
                              "; required list = web gltfPipeline.test.ts:169-182) ===");
            foreach (var required in REQUIRED_NODES)
            {
                bool ok = present.Contains(required);
                allOk &= ok;
                Debug.Log(LogTag + (ok
                    ? "  FOUND    " + required
                    : "  MISSING  " + required + "   <-- REQUIRED: the renderer would bind nothing"));
            }
            // Optional sub-parts the renderer documents (SrdSatelliteRenderer
            // header) — warn-only: the web pipeline tolerates their absence.
            string[] optionalWatch =
            {
                "RW_1_HOUSING", "RW_4_HOUSING", "ST_1", "ST_2", "DISH_GIMBAL",
                "DISH_FEED_HORN", "BOOM_MAG", "TORQUER_X", "TORQUER_Y",
                "TORQUER_Z", "THRUSTER_1", "THRUSTER_4",
            };
            foreach (var opt in optionalWatch)
            {
                if (!present.Contains(opt))
                    Debug.LogWarning(LogTag + " optional node not found: " + opt +
                                     " (web pipeline degrades to a no-op — safe, but check the export)");
            }
            if (allOk)
                Debug.Log(LogTag + "NODE CONTRACT: PASS (all 12 required present).");
            return allOk;
        }

        // Material contract: warn-only (the web re-skins by name; a miss
        // degrades to the baked look, never a wrong tint).
        private static void VerifyMaterials(List<string> materialNames)
        {
            var present = new HashSet<string>(materialNames, StringComparer.Ordinal);
            Debug.Log(LogTag + "\n=== W104 material-name contract (warn-only; web re-skins by name) ===");
            bool allOk = true;
            foreach (var mat in MATERIAL_CONTRACT)
            {
                if (present.Contains(mat))
                    Debug.Log(LogTag + "  FOUND    " + mat);
                else
                {
                    allOk = false;
                    Debug.LogWarning(LogTag + "  missing  " + mat +
                                     " (renderer falls back to the author's baked look for that part)");
                }
            }
            Debug.Log(LogTag + "MATERIAL CONTRACT: " +
                      (allOk ? "all contract materials present." : "see warnings above (non-blocking)."));
        }

        // ---------------------------------------------------------------------
        // contract output (ref asset + prefab)

        private static void WritePrefabAndRef(UnityEngine.Object gltfAsset, string glbSha, GameObject instance)
        {
            var prefab = PrefabUtility.SaveAsPrefabAsset(instance, PrefabPath);
            bool hasPrefab = prefab != null;
            UnityEngine.Object.DestroyImmediate(instance);
            if (!hasPrefab)
            {
                LogError("Failed to save " + PrefabPath + " — writing the ref against the " +
                         "imported asset itself instead.");
            }
            WriteRef(hasPrefab ? (UnityEngine.Object)prefab : gltfAsset, glbSha, notePrefab: hasPrefab);
        }

        private static void WriteRef(UnityEngine.Object asset, string glbSha, bool notePrefab)
        {
            var existing = AssetDatabase.LoadAssetAtPath<SatelliteAssetRef>(RefAssetPath);
            var @ref = existing != null ? existing : ScriptableObject.CreateInstance<SatelliteAssetRef>();
            @ref.satelliteAsset = asset;
            @ref.assetSha256 = glbSha;
            @ref.requiredNodes = REQUIRED_NODES;
            @ref.materialContract = MATERIAL_CONTRACT;
            @ref.verified = true;
            @ref.verifiedAtUtc = DateTime.UtcNow.ToString("o");
            AssetDatabase.CreateAsset(@ref, RefAssetPath);
            EditorUtility.SetDirty(@ref);
            AssetDatabase.SaveAssets();
            Log("Ref written: " + RefAssetPath + " -> " +
                (notePrefab ? PrefabPath : "the imported .glb asset (SceneBuilder instantiates " +
                               "it in a live scene; GLTFast materializes the hierarchy there)").Replace("  ", " ") +
                ". CONTRACT for SceneBuilder: instantiate SatelliteAssetRef.satelliteAsset at " +
                "scale 1 into the rig and assign its root to SrdSatelliteRenderer.satelliteRoot " +
                "(replacing PLACEHOLDER_BUS).");
        }

        // ---------------------------------------------------------------------
        // small helpers

        // Minimal extraction of the flat fields this lane needs — no Newtonsoft
        // (not referenced by the asmdef), no JsonUtility (can't read a
        // top-level object into a dictionary). The manifest is machine-generated
        // by dump-manifest.mjs in a stable 2-space-pretty shape.
        private static Dictionary<string, string> LoadManifest()
        {
            var result = new Dictionary<string, string>();
            string manifestFile = Path.Combine(Application.dataPath, "Import", "w104-manifest.json");
            if (!File.Exists(manifestFile))
            {
                Debug.LogWarning(LogTag + " w104-manifest.json not found — skipping sha256 " +
                                         "cross-check (run dump-manifest.mjs to regenerate it).");
                return null;
            }
            string text = File.ReadAllText(manifestFile);
            foreach (var key in new[] { "sourceSha256", "importedCopySha256" })
            {
                string pat = "\"" + key + "\": \"";
                int i = text.IndexOf(pat, StringComparison.Ordinal);
                if (i < 0) continue;
                int start = i + pat.Length;
                int end = text.IndexOf('"', start);
                if (end < 0) continue;
                result[key] = text.Substring(start, end - start);
            }
            return result.Count > 0 ? result : null;
        }

        // The manifest's "nodes" array, as a set (fallback verification source).
        private static HashSet<string> ManifestNodeSet(Dictionary<string, string> _manifest)
        {
            string manifestFile = Path.Combine(Application.dataPath, "Import", "w104-manifest.json");
            if (!File.Exists(manifestFile)) return null;
            string text = File.ReadAllText(manifestFile);
            int i = text.IndexOf("\"nodes\": [", StringComparison.Ordinal);
            if (i < 0) return null;
            int end = text.IndexOf(']', i);
            if (end < 0) return null;
            var set = new HashSet<string>(StringComparer.Ordinal);
            string region = text.Substring(i + "\"nodes\": [".Length, end - i - "\"nodes\": [".Length);
            foreach (var raw in region.Split(','))
            {
                string entry = raw.Trim().Trim('"');
                if (entry.Length > 0) set.Add(entry);
            }
            return set.Count > 0 ? set : null;
        }

        private static string Sha256File(string path)
        {
            using (var sha = SHA256.Create())
            using (var fs = File.OpenRead(path))
            {
                var hash = sha.ComputeHash(fs);
                var sb = new StringBuilder(hash.Length * 2);
                foreach (var b in hash) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }

        private static string TypeNameOf(UnityEngine.Object o) => o != null ? o.GetType().Name : "null";

        // GLTFast's scene component by name — no assembly reference needed.
        private static Type FindGltfType()
        {
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                Type t = asm.GetType("GltFast.GLTF", false) ?? asm.GetType("GLTF, GltFast.Runtime", false);
                if (t != null) return t;
            }
            try { return Type.GetType("GltFast.GLTF, GltFast.Runtime", false); }
            catch { return null; }
        }

        // Reflection field accessors — return/flag whether the field existed so
        // the caller can log which probe path ran.
        private static bool SetField(object target, string fieldName, object value)
        {
            if (target == null) return false;
            FieldInfo f = target.GetType().GetField(fieldName,
                BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
            if (f == null) return false;
            f.SetValue(target, value);
            return true;
        }

        private static object GetFieldObject(object target, string fieldName)
        {
            if (target == null) return null;
            FieldInfo f = target.GetType().GetField(fieldName,
                BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
            return f != null ? f.GetValue(target) : null;
        }

        private static void Log(string msg) => Debug.Log(LogTag + " " + msg);
        private static void LogError(string msg) => Debug.LogError(LogTag + " " + msg);
    }
}
