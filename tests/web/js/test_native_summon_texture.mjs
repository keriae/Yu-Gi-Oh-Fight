import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {NATIVE_SUMMON_LANDING} from '../../../clients/web/assets/mac-duel-effects/summon-landing-data.js';
import {NATIVE_SUMMON_TEXTURE_EVIDENCE, nativeSummonTextureSpec,
  configureNativeSummonTexture} from '../../../clients/web/native-summon-texture.js';

const original=(category,name)=>{
  const layer=NATIVE_SUMMON_LANDING.categories[category].find(layer=>layer.name===name);
  assert.ok(layer,`${category}/${name} exists in the publisher export`);
  return structuredClone(layer);
};
const fixtures={particleAdd:()=>original('Set','Particle_afterglow_02'),
  unlit:()=>original('Ritual_s1','BK_Magic_01'),
  particleColor:()=>original('Pendulum_s2','Rainbow')};
function configure(layer,{ready=true}={}) {
  const material=new THREE.MeshBasicMaterial({blending:THREE.CustomBlending,
    blendSrc:THREE.SrcAlphaFactor,blendDst:THREE.OneFactor}),loaded=[],
    configured=configureNativeSummonTexture(material,layer,{loadTexture:(url,metadata)=>{
      const texture=new THREE.Texture(ready?{width:2,height:2}:null);
      texture.userData.assetReady=ready;loaded.push({url,metadata,texture});return texture;
    }}),shader={uniforms:{},vertexShader:THREE.ShaderLib.basic.vertexShader,
      fragmentShader:THREE.ShaderLib.basic.fragmentShader};
  if(configured.supported)material.onBeforeCompile(shader);
  return {material,configured,loaded,shader};
}

test('all enabled native texture layers use verified shader blobs and original raw particle samples',()=>{
  const layers=Object.values(NATIVE_SUMMON_LANDING.categories).flat().filter(layer=>layer.shader==='texture'),counts={};
  assert.equal(layers.length,15);
  for(const layer of layers){
    const spec=nativeSummonTextureSpec(layer);assert.equal(spec.supported,true,layer.name);
    assert.ok(NATIVE_SUMMON_TEXTURE_EVIDENCE[spec.kind].compressedSha256.includes(layer.native_shader_blob_sha256));
    assert.equal(layer.particle_colors.length,33);
    assert.ok(layer.particle_colors.every(value=>value.length===4&&value.every(Number.isFinite)));
    counts[spec.kind]=(counts[spec.kind]||0)+1;
    const {configured}=configure(layer);assert.equal(configured.supported,true,layer.name);
  }
  assert.deepEqual(counts,{particleAdd:7,unlit:6,particleColor:2});
});

test('same shader names with unknown blobs, disabled export variants or missing metadata never substitute an effect',()=>{
  for(const fixture of Object.values(fixtures))for(const change of [
    layer=>{layer.native_shader_blob_sha256='unknown';},
    layer=>{layer.shader='unsupported';},layer=>{delete layer.native_properties;},
    layer=>{delete layer.native_properties.keywords;},layer=>{layer.native_shader='OtherShader';},
  ]) {
    const layer=fixture();change(layer);
    const {configured,loaded,material}=configure(layer);
    assert.equal(configured.supported,false);assert.equal(loaded.length,0);
    assert.equal(material.blending,THREE.CustomBlending);
  }
});

test('URP supports only known basic feature values and preserves the original opaque alpha branch',()=>{
  for(const key of ['_ColorMode','_FlipbookBlending','_SoftParticlesEnabled','_CameraFadingEnabled','_DistortionEnabled','_AlphaClip']) {
    const layer=fixtures.unlit();layer.native_properties.floats[key]=1;
    assert.equal(nativeSummonTextureSpec(layer).supported,false,key);
    delete layer.native_properties.floats[key];delete layer.native_properties.shader_defaults[key];
    assert.equal(nativeSummonTextureSpec(layer).supported,false,`${key} missing`);
  }
  const layer=fixtures.unlit();delete layer.native_properties.floats._AlphaClip;
  assert.equal(nativeSummonTextureSpec(layer).supported,true,'an actual shader default is allowed');
  for(const keyword of ['_EMISSION','_FLIPBOOKBLENDING_ON','_SOFTPARTICLES_ON','_ALPHATEST_ON']) {
    const changed=structuredClone(layer);changed.native_properties.keywords.push(keyword);
    assert.equal(nativeSummonTextureSpec(changed).supported,false,keyword);
  }
  assert.doesNotMatch(configure(layer).shader.fragmentShader,/diffuseColor\.a=1\.0/);
  layer.native_properties.floats._Surface=0;
  assert.match(configure(layer).shader.fragmentShader,/diffuseColor\.a=1\.0/);
});

test('ParticleColorTexture rejects unported camera, depth, rotated and clamp sampler variants',()=>{
  for(const key of ['_Camera_Offset','_Soft_Particle','_Texture_Clamp','_MASK_Texture_Clamp','_Rotat','_MASK_Rotat']) {
    const layer=fixtures.particleColor();layer.native_properties.floats[key]=.5;
    assert.equal(nativeSummonTextureSpec(layer).supported,false,key);
  }
  const layer=fixtures.particleAdd();layer.native_properties.keywords=['SOFTPARTICLES_ON'];
  assert.equal(nativeSummonTextureSpec(layer).supported,false);
});

test('raw particle RGBA is independent of material tint and previous tinted samples',()=>{
  const layer=fixtures.particleAdd(),raw=[.2,.3,.4,.5];
  layer.native_properties.colors._TintColor=[.25,.5,2,.75];
  layer.colors=layer.colors.map(()=>[999,999,999,999]);
  const {configured,shader,material}=configure(layer);
  configured.update(123,raw);
  assert.deepEqual(shader.uniforms.nativeParticleColor.value.toArray(),raw);
  assert.deepEqual(shader.uniforms.native_TintColor.value.toArray(),[.25,.5,2,.75]);
  assert.equal(shader.uniforms.nativeTextureTime.value,.123);
  assert.match(shader.fragmentShader,/diffuseColor=texture2D\(native_MainTex,nativeUV\)\*nativeParticleColor\*native_TintColor\*2\.0/);
  assert.equal(material.blending,THREE.CustomBlending);
  assert.equal(material.blendSrc,THREE.SrcAlphaFactor);assert.equal(material.blendDst,THREE.OneFactor);
  assert.equal(material.toneMapped,false);assert.equal(material.vertexColors,false);
});

test('URP and ParticleColorTexture inject their original texture and alpha equations without a second tint',()=>{
  const unlit=configure(fixtures.unlit()),particle=configure(fixtures.particleColor());
  assert.match(unlit.shader.fragmentShader,/texture2D\(native_BaseMap,nativeUV\)\*nativeParticleColor\*native_BaseColor/);
  assert.match(particle.shader.fragmentShader,/clamp\(dot\(nativeTex,native_Alpha_Channel\),0\.0,1\.0\)/);
  assert.match(particle.shader.fragmentShader,/nativeTex\.rgb\*nativeParticleColor\.rgb,nativeAlpha\*nativeParticleColor\.a\*native_Alpha/);
  assert.equal(particle.shader.uniforms.native_TintColor,undefined);
  for(const {shader} of [unlit,particle]) {
    assert.match(shader.vertexShader,/vNativeTextureUV=uv;/);
    assert.doesNotMatch(shader.fragmentShader,/#include <(?:map|tonemapping|colorspace|fog)_fragment>/);
    assert.doesNotMatch(shader.fragmentShader,/max\(max\(|native_TintColor|sin\([^)]*nativeUV/);
  }
});

test('texture readiness gates every required original texture, including an extra mask',()=>{
  const layer=fixtures.particleColor();layer.native_properties.floats._use_MASK_Texture=1;
  const mask={...layer.native_properties.textures._Texture,texture:'/native-original-mask.png'};
  layer.native_properties.textures._MASK_Texture=mask;
  const {configured,loaded}=configure(layer,{ready:false});
  assert.equal(configured.supported,true);assert.equal(configured.textures.length,2);
  assert.deepEqual(loaded.map(entry=>entry.url),[layer.native_properties.textures._Texture.texture,mask.texture]);
  assert.equal(loaded[1].metadata,mask);assert.equal(configured.ready(),false);
  loaded[0].texture.image={width:2,height:2};loaded[0].texture.userData.assetReady=true;
  assert.equal(configured.update(0,[1,1,1,1]),false);
  loaded[1].texture.userData.assetReady=true;assert.equal(configured.ready(),false,'a flag alone does not load an image');
  loaded[1].texture.image={width:2,height:2};assert.equal(configured.ready(),true);
  delete layer.native_properties.textures._MASK_Texture.texture;
  assert.equal(configure(layer).configured.supported,false,'a required missing mask is unsupported');
});

test('original texture ST and atlas UVs are independent from shared texture transforms',()=>{
  const layer=fixtures.particleAdd();layer.native_properties.textures._MainTex.scale=[2,3];
  layer.native_properties.textures._MainTex.offset=[.125,.25];layer.tiles=[2,2];layer.start_frame=.75;
  const {shader,configured}=configure(layer);
  assert.deepEqual(shader.uniforms.nativeBaseST.value.toArray(),[2,3,.125,.25]);
  assert.deepEqual(shader.uniforms.nativeUVScale.value.toArray(),[.5,.5]);
  assert.deepEqual(shader.uniforms.nativeUVOffset.value.toArray(),[.5,.5]);
  assert.match(shader.fragmentShader,/\(vNativeTextureUV\*nativeUVScale\+nativeUVOffset\)\*nativeBaseST\.xy\+nativeBaseST\.zw/);
  configured.update(800,[.1,.2,.3,.4],[9,9,9,9]);
  assert.deepEqual(shader.uniforms.nativeCustom1.value.toArray(),[0,0,0,0]);
});

test('saved Hand custom streams and curves never prove runtime activation; unconfirmed SimpleHDR remains disabled',()=>{
  for(const layer of NATIVE_SUMMON_LANDING.categories.Hand) {
    assert.equal(layer.custom_data.enabled,false);assert.equal(layer.custom_data.use_custom_vertex_streams,false);
    assert.equal(nativeSummonTextureSpec(layer).supported,false);
    const enabled=structuredClone(layer);enabled.shader='texture';
    assert.equal(nativeSummonTextureSpec(enabled).supported,false);
    enabled.custom_data.enabled=true;assert.equal(nativeSummonTextureSpec(enabled).supported,false);
  }
  for(const category of ['Synchro_s1','Synchro_s2'])for(const layer of NATIVE_SUMMON_LANDING.categories[category])
    if(layer.native_shader===NATIVE_SUMMON_TEXTURE_EVIDENCE.simpleHDR.shader)
      assert.equal(nativeSummonTextureSpec(layer).supported,false,`${category}/${layer.name}`);
});
