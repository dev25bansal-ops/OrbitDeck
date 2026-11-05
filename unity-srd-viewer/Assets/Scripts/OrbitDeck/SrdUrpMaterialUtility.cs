// OrbitDeck SRD Viewer — URP material helpers.
//
// FIX (2026-10-20): the viewer built its "translucent" materials by hand:
//     mat.SetFloat("_Surface", 1f);          // 1 = Transparent
//     mat.EnableKeyword("_ALPHABLEND_ON");
// That is a NO-OP under URP 17. Transparency in the URP Unlit/Lit shaders is
// gated by the `_SURFACE_TYPE_TRANSPARENT` shader_feature keyword, which is
// only set by the ShaderGUI (BaseShaderGUI.SetupMaterialBlendModeInternal).
// Setting the `_Surface` float alone leaves the keyword OFF, so the shader
// compiles the OPAQUE variant and the material renders fully opaque. And
// `_ALPHABLEND_ON` is a BUILT-IN-RP keyword that does not exist in URP 17 at
// all — enabling it is dead weight.
//
// The correct recipe (mirroring BaseShaderGUI.SetupMaterialBlendModeInternal
// for SurfaceType.Transparent + BlendMode.Alpha) is:
//   * enable the `_SURFACE_TYPE_TRANSPARENT` shader_feature keyword,
//   * set `_SrcBlend` / `_DstBlend` / `_SrcBlendAlpha` / `_DstBlendAlpha`,
//   * set `_ZWrite` = 0 and disable the DepthOnly pass,
//   * set the "RenderType" override tag to "Transparent",
//   * set the render queue to the Transparent queue,
//   * disable the `_ALPHATEST_ON` / `_ALPHAPREMULTIPLY_ON` keywords.

using UnityEngine;
using UnityEngine.Rendering;

namespace OrbitDeck.SrdViewer
{
    public static class SrdUrpMaterialUtility
    {
        /// <summary>
        /// Configure a URP material for alpha-blended transparency.
        /// Returns false (and leaves the material untouched) if it does not
        /// expose the URP surface-type properties.
        /// </summary>
        public static bool MakeTransparent(Material mat, Color color, bool cullOff = true)
        {
            if (mat == null) return false;
            if (!mat.HasProperty("_Surface")) return false;

            mat.SetColor("_BaseColor", color);
            if (mat.HasProperty("_Color")) mat.SetColor("_Color", color);

            // Surface type + blend mode.
            mat.SetFloat("_Surface", 1f);   // 1 = Transparent (0 = Opaque)
            mat.SetFloat("_Blend", 0f);     // 0 = Alpha
            if (mat.HasProperty("_AlphaClip")) mat.SetFloat("_AlphaClip", 0f);

            // The keyword that actually turns on the transparent shader
            // variant. Without it the OPAQUE variant is used and the alpha
            // value is ignored.
            mat.EnableKeyword("_SURFACE_TYPE_TRANSPARENT");
            mat.DisableKeyword("_ALPHATEST_ON");
            mat.DisableKeyword("_ALPHAPREMULTIPLY_ON");
            mat.DisableKeyword("_ALPHAMODULATE_ON");

            // Blend state (BaseShaderGUI's Alpha mode: srcAlpha / oneMinusSrcAlpha
            // for RGB, One / oneMinusSrcAlpha for alpha).
            mat.SetInt("_SrcBlend", (int)BlendMode.SrcAlpha);
            mat.SetInt("_DstBlend", (int)BlendMode.OneMinusSrcAlpha);
            if (mat.HasProperty("_SrcBlendAlpha")) mat.SetInt("_SrcBlendAlpha", (int)BlendMode.One);
            if (mat.HasProperty("_DstBlendAlpha")) mat.SetInt("_DstBlendAlpha", (int)BlendMode.OneMinusSrcAlpha);
            if (mat.HasProperty("_BlendOp")) mat.SetInt("_BlendOp", (int)BlendOp.Add);
            if (mat.HasProperty("_ZWrite")) mat.SetInt("_ZWrite", 0);

            // Transparent geometry does not write depth, so the DepthOnly pass
            // must be off too (BaseShaderGUI does the same).
            mat.SetShaderPassEnabled("DepthOnly", false);
            mat.SetShaderPassEnabled("ShadowCaster", false);

            mat.SetOverrideTag("RenderType", "Transparent");
            mat.renderQueue = (int)RenderQueue.Transparent;

            if (cullOff && mat.HasProperty("_Cull"))
                mat.SetInt("_Cull", (int)CullMode.Off);
            return true;
        }
    }
}
