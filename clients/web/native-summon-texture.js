import * as THREE from './lib/three/three.module.min.js';

/** Evidence is the uncompressed Metal subprogram in the matching publisher
 * shader's compressedBlob (platform14, offsets[0][0]/compressedLengths[0][0],
 * UnityPy decompress_lz4(...,decompressedLengths[0][0])). Hashes cover that
 * complete uncompressed subprogram blob, not reconstructed ShaderLab text.
 * Particle colours below are raw startColor*ColorOverLifetime, before tint.
 * Unconfirmed ShaderGraph/depth-dependent variants return unsupported.
 */
export const NATIVE_SUMMON_TEXTURE_EVIDENCE = Object.freeze({
  alphaStep:{shader:'VFX_Shader/fxs_AlphaStep_TC_01_b',bundle:'Summon/fxp_somldg/Hand',
    compressedSha256:['93edb13ab6cf754d425fa023e25e12b5f9c5d4715daca53d58f4636eb8a0444b'],
    sha256:'5c73148c861bae5e06e747c18d9159cc45ed8173ae4214b013420a175b0bc252',
    formula:'channel(texture)*smoothstep(mask); subtract(1-custom1.w); two-colour/alpha smoothsteps; raw particle RGBA'},
  particleColor:{shader:'VFX_Shader/Particle/fxs_ParticleColorTexture_01_v14_k',bundle:'Summon/fxp_somldg/Pendulum_s2',
    compressedSha256:['ebbc59ac424175759eddf2c99e3bf616addfb54e08e74aa99df426a0cf1763a9'],
    sha256:'932cbce6052da5dad37dd44d1dd413a0a853a2399f1449695999b9f49b1236d2',
    formula:'RGB=texture.rgb*particle.rgb; A=(useMask?dot(mask,MASK_Channel):dot(texture,Alpha_Channel))*particle.a*Alpha'},
  simpleHDR:{shader:'VFX_Shader/Particle/fxs_SimpleHDR_MASKplus_01_v14_b',bundle:'Summon/fxp_somldg/Synchro_s2',
    compressedSha256:['e8d0a003453229fefba5b19612f6513e0fc6a07321217c0fe3d75c565c9fccad'],
    sha256:'5b1fa8456bff56e73d4363e356d2599955e3773b7a6412f6a32e1e52c6d3cfac',
    formula:'RGB=mix(linearToSRGB(Color01),linearToSRGB(Color02),colourSmoothstep)*particle.rgb; A=alphaSmoothstep*optionalMask*Alpha*particle.a'},
  particleAdd:{shader:'Ygom/Effect/C_ParticleAdd',bundle:'Summon/fxp_somldg/Xyz_s1',
    compressedSha256:['0cadf3584e1ccbb8bb175c382b9b566177da85d059bd0684ba1b10ccef769da0'],
    sha256:'11c3acbc4aa4fcf568b56916a3fc25f2094ab63492cf314c1016d8e7784effb6',
    formula:'RGBA=2*particleRGBA*TintColor*MainTex'},
  unlit:{shader:'Universal Render Pipeline/Particles/Unlit',bundle:'Summon/fxp_somldg/Xyz_s1',
    // The three publisher blobs contain byte-identical basic COLOR0 fragment
    // arithmetic; their other stripped/compiled variants differ.
    compressedSha256:['f56c46305099fe1598b9d20685797243c4aed37e2ea6bb0df966cfc1a0006bd9',
      '0a7ca3c4ce9323b95d4ee94196ca09fa2652b00a81fddd47bb39e68dbebb2896',
      '635c8704ea684590c99c345777ec3d25afa08fba74edd3e5b05a4897f1d6dcc4'],
    alternateSha256:['6dfc7c85c09d914575b3467cdf56f52c3aa48742803bc1a55356f28b1a37f964',
      'd87ee3751c5504e5e3169042763370ab59c1a770cfb4090987338b7e12d490dc'],
    sha256:'99199e48d671cbaca51859289c071ed23b83aa66163765b865634c3dc6284a77',
    formula:'RGBA=BaseMap*BaseColor*particleRGBA; opaque Surface forces A=1'},
});

const finite=value=>typeof value==='number'&&Number.isFinite(value),
  array=(value,count)=>Array.isArray(value)&&value.length>=count&&value.slice(0,count).every(finite),
  unsupported=reason=>({supported:false,reason});

function nativeConstants(props) {
  const floats={},colors={};
  for(const [key,value] of Object.entries(props?.shader_defaults||{}))
    (Array.isArray(value)?colors:floats)[key]=value;
  return {floats:{...floats,...props?.floats},colors:{...colors,...props?.colors}};
}

/** Classification uses the actual shader name and saved parameters. It does
 * not infer a fragment program from a material/particle/texture filename. */
export function nativeSummonTextureSpec(layer) {
  const props=layer?.native_properties,name=layer?.native_shader,
    {floats,colors}=nativeConstants(props),keywords=props?.keywords,
    floatKeys=keys=>keys.every(key=>finite(floats[key])),colorKeys=keys=>keys.every(key=>array(colors[key],4));
  if(!props||!name||!Array.isArray(keywords))return unsupported('Missing original shader/material properties');
  if(layer.shader!=='texture')return unsupported('Original exporter has not enabled this texture variant');
  const evidence=Object.values(NATIVE_SUMMON_TEXTURE_EVIDENCE).find(entry=>entry.shader===name);
  if(!evidence?.compressedSha256.includes(layer.native_shader_blob_sha256))
    return unsupported('Original shader blob has no confirmed fragment port');
  let kind;
  if(name===NATIVE_SUMMON_TEXTURE_EVIDENCE.alphaStep.shader) {
    kind='alphaStep';
    if(!floatKeys(['_Alpha_Smoothstep_Blur','_Color_Rate','_Rotation','_Tiling_X','_Tiling_Y','_use_Smoothstep','_Texture_Smoothstep',
      '_Texture_Smoothstep_Blur','_Scroll_X','_Scroll_Y','_MASK_Rotation','_MASK_Smoothstep','_MASK_Smoothstep_Blur'])||
      !colorKeys(['_Color_01','_Color_02','_Texture_Cgannel_Selection','_MASK_Cgannel_Selection']))return unsupported('Incomplete AlphaStep constants');
    if(['_Alpha_Smoothstep_Blur','_Color_Rate','_Texture_Smoothstep_Blur','_MASK_Smoothstep_Blur'].some(key=>floats[key]<=0))return unsupported('Undefined AlphaStep smoothstep divisor');
    const custom=layer.custom_data;
    if(!custom||custom.enabled!==true||custom.use_custom_vertex_streams!==true||custom.modes?.[0]!==1||!Array.isArray(custom.vertex_streams)||custom.vertex_streams.join(',')!=='0,1,3,4,32,34'||
      !Array.isArray(custom.vectors0)||custom.vectors0.length!==33||!custom.vectors0.every(value=>array(value,4)))
      return unsupported('AlphaStep requires proven active UV/Custom1XY/Custom1XYZW streams and samples');
  } else if(name===NATIVE_SUMMON_TEXTURE_EVIDENCE.particleColor.shader) {
    kind='particleColor';
    if(!floatKeys(['_Camera_Offset','_Soft_Particle','_Texture_Clamp','_MASK_Texture_Clamp','_Rotat','_MASK_Rotat','_use_MASK_Texture','_Alpha'])||
      !colorKeys(['_Tiling','_Offset','_MASK_Tilig','_MASK_Offset','_Alpha_Channel','_MASK_Channel']))return unsupported('Incomplete ParticleColorTexture constants');
    if(floats._Camera_Offset!==0||floats._Soft_Particle!==0)return unsupported('ParticleColorTexture camera/depth variant is not ported');
    if(floats._Texture_Clamp!==0||floats._MASK_Texture_Clamp!==0)return unsupported('ParticleColorTexture alternate clamp sampler is not ported');
    if(floats._Rotat!==0||floats._MASK_Rotat!==0)return unsupported('ParticleColorTexture rotation variant is not ported');
  } else if(name===NATIVE_SUMMON_TEXTURE_EVIDENCE.simpleHDR.shader) {
    kind='simpleHDR';
    if(!floatKeys(['_Alpha','_CameraOffset','_Soft_Particle','_Rotation','_Tiling_Y','_Tiling_Z','_Color_Smoothstep','_Color_SmoothstepBlur',
      '_Alpha_Smoothstep','_Alpha_SmoothstepBlur','_MASK_switch_ON','_MASK_Rotation','_MASK_Tiling_Y','_MASK_Tiling_Z',
      '_MASK_Alpha_Smoothstep','_MASK_Alpha_SmoothstepBlur'])||!colorKeys(['_Color_01','_Color_02','_Channel_Selection','_MASK_Channel_Selection']))
      return unsupported('Incomplete SimpleHDR constants');
    if(floats._CameraOffset!==0||floats._Soft_Particle!==0)return unsupported('SimpleHDR camera/depth variant is not ported');
    if(['_Color_SmoothstepBlur','_Alpha_SmoothstepBlur','_MASK_Alpha_SmoothstepBlur'].some(key=>floats[key]<=0))return unsupported('Undefined SimpleHDR smoothstep divisor');
    // INTERP0.zw is a custom-stream UV offset in the decoded vertex/fragment
    // pair. The actual six publisher layers have both enabling flags false
    // and standard Position/Normal/Color/UV streams. Omit this inactive input
    // instead of sampling a saved curve that Unity never enables.
    const custom=layer.custom_data;
    if(!custom||custom.enabled!==false||custom.use_custom_vertex_streams!==false||
      !Array.isArray(custom.vertex_streams)||custom.vertex_streams.join(',')!=='0,1,3,4')
      return unsupported('SimpleHDR custom vertex UV offset is not confirmed');
  } else if(name===NATIVE_SUMMON_TEXTURE_EVIDENCE.particleAdd.shader) {
    kind='particleAdd';
    if(!colorKeys(['_TintColor']))return unsupported('Missing native C_ParticleAdd tint');
    if(keywords.some(value=>/SOFTPARTICLES/.test(value)))return unsupported('C_ParticleAdd soft-depth variant is not ported');
  } else if(name===NATIVE_SUMMON_TEXTURE_EVIDENCE.unlit.shader) {
    kind='unlit';
    if(!colorKeys(['_BaseColor'])||![0,1].includes(floats._Surface))return unsupported('Missing native URP base colour/Surface');
    const features=['_ColorMode','_FlipbookBlending','_SoftParticlesEnabled','_CameraFadingEnabled','_DistortionEnabled','_AlphaClip'];
    if(!floatKeys(features)||features.some(key=>floats[key]!==0)||
      keywords.some(value=>/EMISSION|COLOROVERLAY|COLORADDSUBDIFF|COLORMULTIPLY|FLIPBOOKBLENDING|SOFTPARTICLES|FADING|DISTORTION|ALPHATEST/.test(value)))
      return unsupported('URP particle variant requires an unported keyword/feature');
  } else return unsupported('Original texture shader has no confirmed fragment port');
  return {supported:true,kind,shader:name,evidence:NATIVE_SUMMON_TEXTURE_EVIDENCE[kind]};
}

const GLSL_COMMON=`
uniform vec4 nativeParticleColor;
uniform vec4 nativeCustom1;
uniform float nativeTextureTime;
uniform vec2 nativeUVScale;
uniform vec2 nativeUVOffset;
float nativeSmooth(float value,float threshold,float width){
  float t=clamp((value-threshold)/width,0.0,1.0);return t*t*(3.0-2.0*t);
}
vec2 nativeRotate(vec2 uv,float degrees){
  float angle=degrees*0.0174532924,c=cos(angle),s=sin(angle);vec2 p=uv-vec2(.5);
  return vec2(dot(p,vec2(c,s)),dot(p.yx,vec2(c,-s)))+vec2(.5);
}
float nativeChannel(vec4 texel,vec4 channel){return dot(texel.rgb,channel.rgb)+min(texel.a*channel.a,1.0);}
vec3 nativeLinearToSRGB(vec3 value){
  vec3 high=exp2(log2(abs(value))*vec3(.416666657))*vec3(1.05499995)-vec3(.0549999997);
  return mix(high,value*vec3(12.9232101),lessThanEqual(value,vec3(.00313080009)));
}
`;

function sampleCustom(layer,elapsed) {
  const samples=layer.custom_data?.vectors0;if(!samples)return [0,0,0,0];
  const index=Math.max(0,Math.min(32,elapsed/Math.max(1,layer.lifetime)*32)),lo=Math.floor(index),hi=Math.min(32,lo+1),t=index-lo;
  return samples[lo].map((value,axis)=>value+(samples[hi][axis]-value)*t);
}

/** Configure a MeshBasicMaterial without creating substitute graphics.
 * loadTexture(url, metadata) must return a caller-owned native-space clone;
 * the caller owns/disposes every returned texture, including an extra MASK.
 * update receives elapsed time since the particle's delay and RAW RGBA.
 * ready() gates rendering until all native textures are actually loaded.
 */
export function configureNativeSummonTexture(material,layer,{loadTexture}={}) {
  const spec=nativeSummonTextureSpec(layer);if(!spec.supported)return spec;
  const props=layer.native_properties,{floats,colors}=nativeConstants(props),slots=props.textures||{},uniforms={
    nativeParticleColor:{value:new THREE.Vector4(1,1,1,1)},nativeCustom1:{value:new THREE.Vector4(0,0,0,0)},
    nativeTextureTime:{value:0},nativeUVScale:{value:new THREE.Vector2(1,1)},nativeUVOffset:{value:new THREE.Vector2(0,0)},
  },textures=[];
  const number=key=>{const name='native'+key;uniforms[name]={value:floats[key]};return name;},
    vector=key=>{const name='native'+key;uniforms[name]={value:new THREE.Vector4(...colors[key])};return name;},
    texture=slot=>{
      const metadata=slots[slot],url=metadata?.texture;
      if(!url)return null;
      const value=loadTexture?.(url,metadata)||((material.map?.userData?.nativeTextureSlot===slot)?material.map:null);
      if(!value)return null;
      const name='native'+slot;uniforms[name]={value};textures.push(value);return name;
    };
  let declarations=GLSL_COMMON,body,main,mask;
  const n=keys=>{for(const key of keys)declarations+=`uniform float ${number(key)};\n`;},
    v=keys=>{for(const key of keys)declarations+=`uniform vec4 ${vector(key)};\n`;},
    sampler=slot=>{const name=texture(slot);if(name)declarations+=`uniform sampler2D ${name};\n`;return name;};
  if(spec.kind==='alphaStep') {
    main=sampler('_Texture');mask=sampler('_MASK');
    if(!main||!mask)return unsupported('AlphaStep requires both original texture and mask');
    n(['_Alpha_Smoothstep_Blur','_Color_Rate','_Rotation','_Tiling_X','_Tiling_Y','_use_Smoothstep','_Texture_Smoothstep',
      '_Texture_Smoothstep_Blur','_Scroll_X','_Scroll_Y','_MASK_Rotation','_MASK_Smoothstep','_MASK_Smoothstep_Blur']);
    v(['_Color_01','_Color_02','_Texture_Cgannel_Selection','_MASK_Cgannel_Selection']);
    body=`vec2 nativeUV=uv*nativeUVScale+nativeUVOffset;
vec2 nativeTexUV=nativeRotate(nativeUV,native_Rotation)*vec2(native_Tiling_X,native_Tiling_Y)+nativeCustom1.xy+vec2(1.0)-nativeTextureTime*vec2(native_Scroll_X,native_Scroll_Y);
float nativeTex=nativeChannel(texture2D(${main},nativeTexUV),native_Texture_Cgannel_Selection);
if(native_use_Smoothstep!=0.0)nativeTex=nativeSmooth(nativeTex,native_Texture_Smoothstep,native_Texture_Smoothstep_Blur);
float nativeMask=nativeChannel(texture2D(${mask},nativeRotate(nativeUV,native_MASK_Rotation)),native_MASK_Cgannel_Selection);
nativeMask=nativeSmooth(nativeMask,native_MASK_Smoothstep,native_MASK_Smoothstep_Blur);
float nativeCut=clamp(nativeTex*nativeMask,0.0,1.0)-(1.0-nativeCustom1.w);
float nativeMix=nativeSmooth(nativeCut,0.0,native_Color_Rate);
vec3 nativeRGB=mix(nativeLinearToSRGB(native_Color_01.rgb),nativeLinearToSRGB(native_Color_02.rgb),nativeMix)*nativeParticleColor.rgb;
float nativeAlpha=clamp(nativeSmooth(nativeCut,0.0,native_Alpha_Smoothstep_Blur)*nativeParticleColor.a,0.0,1.0);
diffuseColor=vec4(nativeRGB,nativeAlpha);`;
  } else if(spec.kind==='particleColor') {
    main=sampler('_Texture');if(floats._use_MASK_Texture!==0)mask=sampler('_MASK_Texture');
    if(!main||floats._use_MASK_Texture!==0&&!mask)return unsupported('ParticleColorTexture requires its original texture/mask');
    n(['_Rotat','_MASK_Rotat','_Alpha']);v(['_Tiling','_Offset','_MASK_Tilig','_MASK_Offset','_Alpha_Channel','_MASK_Channel']);
    body=`vec2 nativeUV=uv*nativeUVScale+nativeUVOffset;
vec2 nativeTexUV=nativeRotate(nativeUV,native_Rotat)*native_Tiling.xy+native_Offset.xy;
vec4 nativeTex=texture2D(${main},nativeTexUV);
float nativeAlpha=${mask?`clamp(dot(texture2D(${mask},nativeRotate(nativeUV,native_MASK_Rotat)*native_MASK_Tilig.xy+native_MASK_Offset.xy),native_MASK_Channel),0.0,1.0)`:'clamp(dot(nativeTex,native_Alpha_Channel),0.0,1.0)'};
diffuseColor=vec4(nativeTex.rgb*nativeParticleColor.rgb,nativeAlpha*nativeParticleColor.a*native_Alpha);`;
  } else if(spec.kind==='simpleHDR') {
    main=sampler('_Texture');if(floats._MASK_switch_ON!==0)mask=sampler('_MASK');
    if(!main||floats._MASK_switch_ON!==0&&!mask)return unsupported('SimpleHDR requires its original texture/mask');
    n(['_Alpha','_Rotation','_Tiling_Y','_Tiling_Z','_Color_Smoothstep','_Color_SmoothstepBlur','_Alpha_Smoothstep','_Alpha_SmoothstepBlur',
      '_MASK_Rotation','_MASK_Tiling_Y','_MASK_Tiling_Z','_MASK_Alpha_Smoothstep','_MASK_Alpha_SmoothstepBlur']);
    v(['_Color_01','_Color_02','_Channel_Selection','_MASK_Channel_Selection']);
    body=`vec2 nativeUV=uv*nativeUVScale+nativeUVOffset;
vec2 nativeTexUV=nativeRotate(nativeUV,-native_Rotation)*vec2(native_Tiling_Y,native_Tiling_Z);
float nativeTex=dot(texture2D(${main},nativeTexUV),native_Channel_Selection);
float nativeMix=nativeSmooth(nativeTex,native_Color_Smoothstep,native_Color_SmoothstepBlur);
vec3 nativeRGB=mix(nativeLinearToSRGB(native_Color_01.rgb),nativeLinearToSRGB(native_Color_02.rgb),nativeMix)*nativeParticleColor.rgb;
float nativeAlpha=nativeSmooth(nativeTex,native_Alpha_Smoothstep,native_Alpha_SmoothstepBlur);
${mask?`nativeAlpha*=nativeSmooth(dot(texture2D(${mask},nativeRotate(nativeUV,-native_MASK_Rotation)*vec2(native_MASK_Tiling_Y,native_MASK_Tiling_Z)),native_MASK_Channel_Selection),native_MASK_Alpha_Smoothstep,native_MASK_Alpha_SmoothstepBlur);`:''}
diffuseColor=vec4(nativeRGB,nativeAlpha*native_Alpha*nativeParticleColor.a);`;
  } else {
    const slot=spec.kind==='particleAdd'?'_MainTex':'_BaseMap';main=sampler(slot);
    if(!main)return unsupported('Missing original particle texture');
    v([spec.kind==='particleAdd'?'_TintColor':'_BaseColor']);
    const metadata=slots[slot]||props.texture_slots?.[slot];
    if(!array(metadata?.scale,2)||!array(metadata?.offset,2))return unsupported('Missing original particle texture ST');
    uniforms.nativeBaseST={value:new THREE.Vector4(...metadata.scale,...metadata.offset)};declarations+='uniform vec4 nativeBaseST;\n';
    body=`vec2 nativeUV=(uv*nativeUVScale+nativeUVOffset)*nativeBaseST.xy+nativeBaseST.zw;
diffuseColor=texture2D(${main},nativeUV)*nativeParticleColor*${spec.kind==='particleAdd'?'native_TintColor*2.0':'native_BaseColor'};
${spec.kind==='unlit'&&floats._Surface!==1?'diffuseColor.a=1.0;':''}`;
  }
  const tiles=layer.tiles;
  if(tiles&&array(tiles,2)&&tiles.every(value=>Number.isInteger(value)&&value>0)&&finite(layer.start_frame)) {
    const frame=Math.floor(layer.start_frame*tiles[0]*tiles[1]);
    uniforms.nativeUVScale.value.set(1/tiles[0],1/tiles[1]);
    uniforms.nativeUVOffset.value.set((frame%tiles[0])/tiles[0],Math.floor(frame/tiles[0])/tiles[1]);
  }
  // vNativeTextureUV is the original mesh UV, independent of map transforms.
  declarations=declarations.replace(/\buv\b/g,'vNativeTextureUV');body=body.replace(/\buv\b/g,'vNativeTextureUV');
  material.toneMapped=false;material.vertexColors=false;
  material.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,uniforms);
    shader.vertexShader='varying vec2 vNativeTextureUV;\n'+shader.vertexShader.replace('#include <uv_vertex>','#include <uv_vertex>\nvNativeTextureUV=uv;');
    shader.fragmentShader='varying vec2 vNativeTextureUV;\n'+declarations+shader.fragmentShader.replace('#include <map_fragment>',body)
      .replace('#include <tonemapping_fragment>','').replace('#include <colorspace_fragment>','').replace('#include <fog_fragment>','');
  };
  material.customProgramCacheKey=()=>`native-summon-texture-${spec.kind}-${layer.native_shader_blob_sha256}-${Boolean(mask)}-${floats._Surface===1}`;
  material.userData.nativeTemporalUniforms={...(material.userData.nativeTemporalUniforms||{}),nativeTextureTime:uniforms.nativeTextureTime,nativeParticleColor:uniforms.nativeParticleColor,nativeCustom1:uniforms.nativeCustom1};
  material.userData.nativeShaderEvidence=spec.evidence;material.needsUpdate=true;
  const ready=()=>textures.every(texture=>texture.userData?.assetReady===true&&Boolean(texture.image));
  return {...spec,uniforms,textures,ready,update(elapsed,particleColor,custom1) {
    uniforms.nativeTextureTime.value=elapsed/1000;
    if(array(particleColor,4))uniforms.nativeParticleColor.value.fromArray(particleColor);
    uniforms.nativeCustom1.value.fromArray(spec.kind==='alphaStep'?(array(custom1,4)?custom1:sampleCustom(layer,elapsed)):[0,0,0,0]);
    return ready();
  }};
}
