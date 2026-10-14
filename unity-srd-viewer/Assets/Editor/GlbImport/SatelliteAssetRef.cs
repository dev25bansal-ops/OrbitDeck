// OrbitDeck SRD Viewer — well-known asset reference for the imported satellite GLB.
//
// CONTRACT for the SceneBuilder lane:
//   1. Editor menu "OrbitDeck/SRD Viewer/Import Satellite GLB + Verify W104"
//      (Assets/Editor/GlbImport/SatelliteGlbImporter.cs) writes this asset
//      (Assets/Import/SatelliteAssetRef.asset) AFTER a passing W104 contract
//      verification. It is the ONE place the scene builder/renderer finds the
//      real satellite.
//   2. The scene builder must INSTANTIATE `satelliteAsset` (the imported prefab
//      / GLTF asset — a persistent Object, never a scene Transform) into the rig
//      and assign the resulting root Transform to
//      SrdSatelliteRenderer.satelliteRoot, replacing the bootstrap's
//      PLACEHOLDER_BUS cube. World scale is NOT applied here: the renderer's
//      worldUnitsPerMeter handles display scaling, so keep the instance at
//      local scale 1 (the GLB is real-world meters; import scale is 1.0).
//   3. If `satelliteAsset` is null, the verification failed (or the import menu
//      was never run) — the renderer must keep its placeholder, and the import
//      Console log (search "[GlbImport]") explains why.
//
// Lives in the Editor asmdef on purpose: a ScriptableObject that only the editor
// writes is never needed by a build (the instantiated prefab carries the model).
using UnityEngine;

namespace OrbitDeck.SrdViewer.Editor
{
    [CreateAssetMenu(menuName = "OrbitDeck/SRD Viewer/Satellite Asset Ref", fileName = "SatelliteAssetRef")]
    public class SatelliteAssetRef : ScriptableObject
    {
        [Tooltip("The imported satellite.glb asset (GLTFast: GLTF; fallback: Prefab/Model). " +
                 "Instantiate this — never reference a scene Transform.")]
        public Object satelliteAsset;

        [Tooltip("sha256 of the .glb byte stream this ref was written from (re-import guard).")]
        public string assetSha256 = "";

        [Tooltip("W104 REQUIRED node names (lockstep with src/web/tests/unit/gltfPipeline.test.ts).")]
        public string[] requiredNodes;

        [Tooltip("W104 material-name contract (warn-only re-skin keys).")]
        public string[] materialContract;

        [Tooltip("True only after a full W104 verification pass.")]
        public bool verified;

        public string verifiedAtUtc = "";
    }
}
