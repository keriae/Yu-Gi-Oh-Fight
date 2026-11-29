/** Native forward-pass state and the supported original field shader branches. */
export function nativeTextureColorSpace(THREE,data,{normal=false}={}) {
  if(data?.color_space==='linear')return THREE.NoColorSpace;
  if(data?.color_space==='srgb')return THREE.SRGBColorSpace;
  return normal?THREE.NoColorSpace:THREE.SRGBColorSpace;
}

/** AvatarShader1's original Metal forward fragment, lines 278–295. Its
 * independent rim/shadow-brightness emission uses the geometric normal before
 * normal mapping. The 0.217637643 offset is source-authored and is not clamped.
 * Other AvatarSkin/Rim variants have distinct formulas and remain separate.
 */
export function nativeAvatarRimParameters(data) {
  const native=data?.native, floats=native?.floats, color=native?.colors?._RimLightColor;
  if(native?.shader!=='Shader Graphs/AvatarShader1'||!Array.isArray(color)||color.length<3||!color.slice(0,3).every(Number.isFinite)
    ||!Number.isFinite(floats?._RimLightThickness)||!Number.isFinite(floats?._ShadowBrightness))return null;
  return {color:color.slice(0,3),thickness:floats._RimLightThickness,shadowBrightness:floats._ShadowBrightness};
}

function applyNativeAvatarRim(THREE,material,data) {
  const parameters=nativeAvatarRimParameters(data);if(!parameters)return;
  const uniforms={nativeRimColor:{value:new THREE.Vector3(...parameters.color)},nativeRimThickness:{value:parameters.thickness},nativeShadowBrightness:{value:parameters.shadowBrightness}};
  const previous=material.onBeforeCompile;
  material.onBeforeCompile=function(shader,renderer){
    previous.call(this,shader,renderer);Object.assign(shader.uniforms,uniforms);
    shader.fragmentShader='uniform vec3 nativeRimColor; uniform float nativeRimThickness; uniform float nativeShadowBrightness;\n'+shader.fragmentShader
      .replace('#include <normal_fragment_begin>','#include <normal_fragment_begin>\nvec3 nativeRimGeometricNormal = normal;')
      .replace('#include <emissivemap_fragment>',`#include <emissivemap_fragment>
        vec3 nativeRimView = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(vViewPosition);
        float nativeRimFacing = clamp(dot(normalize(nativeRimGeometricNormal), nativeRimView), 0.0, 1.0);
        float nativeRimAmount = 2.0 * pow(1.0 - nativeRimFacing, nativeRimThickness) - 0.217637643;
        vec3 nativeRimEmission = nativeRimAmount * nativeRimColor;
        totalEmissiveRadiance += nativeRimEmission * (1.0 - nativeShadowBrightness) + vec3(nativeShadowBrightness);`);
  };
  material.customProgramCacheKey=()=> 'native-avatar-shader1-rim-v1';
  material.userData.nativeRimUniforms=uniforms;
}

export function createNativeAppearanceMaterial(THREE,data,{texture}={}) {
  const source=data.native,color=data.color||[1,1,1,1],map=texture?.(data.textures?.color),
    side=source?source.cull===0?THREE.DoubleSide:source.cull===1?THREE.BackSide:THREE.FrontSide:THREE.DoubleSide,
    parameters={color:new THREE.Color(...color.slice(0,3)),map,side,transparent:source?.transparent??color[3]<1,opacity:color[3]};
  let material;
  const shader=source?.shader;
  if(shader==='Shader Graphs/fxs_BG_ple_001'||shader==='Shader Graphs/fxs_BG_ple_003') {
    const first=shader.endsWith('_001'),nativeColor=source.colors?.[first?'Color_A55A2158':'Color_EC461EBE']||[1,1,1,1],floats=source.floats||{},vectors=source.colors||{};
    const uniforms={nativeMap:{value:map},nativeTime:{value:0},nativeTint:{value:new THREE.Vector3(...nativeColor.slice(0,3))},
      nativeAlpha:{value:floats.Vector1_530BC60A??0},nativeScroll:{value:new THREE.Vector2(floats.Vector1_7E4CEF2??0,floats.Vector1_68F28F0B??0)},
      nativeScrollA:{value:new THREE.Vector2(...(vectors.Vector2_370DD8C||[0,0]).slice(0,2))},nativeScrollB:{value:new THREE.Vector2(...(vectors.Vector2_C6C5F1FC||[0,0]).slice(0,2))},
      nativeTilingA:{value:new THREE.Vector2(...(vectors.Vector2_5222FD66||[1,1]).slice(0,2))},nativeTilingB:{value:new THREE.Vector2(...(vectors.Vector2_4BEFB332||[1,1]).slice(0,2))}};
    material=new THREE.ShaderMaterial({side,transparent:parameters.transparent,uniforms,
      vertexShader:'attribute vec4 nativeColor; varying vec2 vNativeUv; varying vec4 vNativeColor; void main(){vNativeUv=uv;vNativeColor=nativeColor;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader:`uniform sampler2D nativeMap; uniform float nativeTime; uniform vec3 nativeTint; uniform float nativeAlpha; uniform vec2 nativeScroll; uniform vec2 nativeScrollA; uniform vec2 nativeScrollB; uniform vec2 nativeTilingA; uniform vec2 nativeTilingB; varying vec2 vNativeUv; varying vec4 vNativeColor;
        void main(){${first?'vec4 sampleColor=texture2D(nativeMap,vNativeUv+nativeTime*nativeScroll);float alpha=sampleColor.a*nativeAlpha;gl_FragColor=vec4(nativeTint*sampleColor.rgb+vec3(alpha),alpha);':'float r=texture2D(nativeMap,vNativeUv*nativeTilingA+nativeTime*nativeScrollA).r;float g=texture2D(nativeMap,vNativeUv*nativeTilingB+nativeTime*nativeScrollB).g;float amount=r+g;gl_FragColor=vec4(amount*vNativeColor.rgb*nativeTint,amount*vNativeColor.r);'}
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        }`});
    material.userData.nativeTick=time=>uniforms.nativeTime.value=time;
  }else if(source?.unlit)material=new THREE.MeshBasicMaterial(parameters);
  else material=new THREE.MeshStandardMaterial({...parameters,normalMap:texture?.(data.textures?.normal,true),normalScale:new THREE.Vector2(source?.floats?._NormalPower??source?.floats?._BumpScale??.2,source?.floats?._NormalPower??source?.floats?._BumpScale??.2),metalness:Math.min(1,Math.max(0,Number(data.metalness)||0)),roughness:Math.min(1,Math.max(.1,Number(data.roughness)||.55))});
  if(source){
    material.depthWrite=source.depth_write;
    material.colorWrite=source.color_mask!==0;
    material.visible=!source.hidden;
    // Native custom fragments supply their own RGB; only generic branches
    // use Three's premultiplication for the explicit Unity keyword.
    if(!material.isShaderMaterial)material.premultipliedAlpha=source.premultiplied_alpha===true;
    if(source.alpha_clip)material.alphaTest=Math.max(0,Math.min(1,source.cutoff));
    if(source.transparent){
      const factors=[THREE.ZeroFactor,THREE.OneFactor,THREE.DstColorFactor,THREE.SrcColorFactor,THREE.OneMinusDstColorFactor,THREE.SrcAlphaFactor,THREE.OneMinusSrcColorFactor,THREE.DstAlphaFactor,THREE.OneMinusDstAlphaFactor,THREE.SrcAlphaSaturateFactor,THREE.OneMinusSrcAlphaFactor],operations=[THREE.AddEquation,THREE.SubtractEquation,THREE.ReverseSubtractEquation,THREE.MinEquation,THREE.MaxEquation];
      material.blending=THREE.CustomBlending;material.blendSrc=factors[source.src_blend]??THREE.SrcAlphaFactor;material.blendDst=factors[source.dst_blend]??THREE.OneMinusSrcAlphaFactor;
      material.blendSrcAlpha=factors[source.src_blend_alpha]??THREE.OneFactor;material.blendDstAlpha=factors[source.dst_blend_alpha]??THREE.OneMinusSrcAlphaFactor;
      material.blendEquation=operations[source.blend_op]??THREE.AddEquation;material.blendEquationAlpha=operations[source.blend_op_alpha]??THREE.AddEquation;
    }
  }
  if(material.isMeshStandardMaterial)applyNativeAvatarRim(THREE,material,data);
  return material;
}
