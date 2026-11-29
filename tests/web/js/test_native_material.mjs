import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {createNativeAppearanceMaterial,nativeTextureColorSpace} from '../../../clients/web/native-material.js';
const read=(category,id,side='near')=>JSON.parse(fs.readFileSync(new URL(`../../../clients/web/assets/mac-appearance/${category}/models/${id}/${side}/model.json`,import.meta.url),'utf8'));
const field=read('field',1090002),stand=read('stand',1110002),texture=()=>new THREE.Texture();

test('the actual nondefault floor retains its native unlit texture instead of acquiring PBR lighting',()=>{
  const source=field.materials.find(material=>material.name==='MT_Mat_003_03_near'),material=createNativeAppearanceMaterial(THREE,source,{texture});
  assert.equal(source.native.shader,'Shader Graphs/UnlitRecieveShadow');assert.ok(material.isMeshBasicMaterial);assert.ok(material.map);assert.equal(material.transparent,false);assert.equal(material.side,THREE.FrontSide);material.dispose();
});

test('the native stand shadow keeps texture alpha despite its opaque color alpha',()=>{
  const source=stand.materials.find(material=>material.name==='MT_AvatarStand_003_02_near'),material=createNativeAppearanceMaterial(THREE,source,{texture});
  assert.equal(source.color[3],1);assert.equal(material.transparent,true);assert.equal(material.depthWrite,false);assert.equal(material.blending,THREE.CustomBlending);assert.equal(material.blendSrc,THREE.SrcAlphaFactor);assert.equal(material.blendDst,THREE.OneMinusSrcAlphaFactor);material.dispose();
});

test('native graph planes use their original texture property and time/alpha uniforms',()=>{
  for(const ending of ['001','003']){
    const source=field.materials.find(material=>material.native.shader==='Shader Graphs/fxs_BG_ple_'+ending),material=createNativeAppearanceMaterial(THREE,source,{texture});
    assert.equal(source.textures.color.property,'Texture2D_78272F5B');assert.ok(material.isShaderMaterial);assert.equal(material.transparent,true);assert.ok(material.uniforms.nativeMap.value);
    material.userData.nativeTick(2.5);assert.equal(material.uniforms.nativeTime.value,2.5);material.dispose();
  }
});

test('lighting helpers are absent while real debris keeps its own declared native diffuse map',()=>{
  assert.ok(!field.meshes.some(mesh=>mesh.name==='GetLightDummy'));
  const debris=field.materials.find(material=>material.name==='fxm_BG_piece_destroy_anim_03');assert.equal(debris.textures.color.property,'Texture2D_3F200306');assert.ok(field.native_default_pose.length);
});

test('AvatarShader1 cuts the actual body texture holes even with no saved alpha clip toggle',()=>{
  const model=JSON.parse(fs.readFileSync(new URL('../../../clients/web/assets/mac-appearance/mate/models/1000018/model.json',import.meta.url),'utf8'));
  for(const name of ['M10747_Mat01','M10747_Mat13']){
    const source=model.materials.find(material=>material.name===name),material=createNativeAppearanceMaterial(THREE,source,{texture});
    assert.equal(source.native.shader,'Shader Graphs/AvatarShader1');assert.equal(source.native.alpha_clip,true);assert.equal(material.alphaTest,.5);material.dispose();
  }
});

test('the original grave shadow keyword enables premultiplied output without altering custom plane fragments',()=>{
  const source=read('grave',1100041,'far').materials.find(material=>material.name==='MT_Grave_049_02_near'),material=createNativeAppearanceMaterial(THREE,source,{texture});
  assert.ok(source.native.valid_keywords.includes('_ALPHAPREMULTIPLY_ON'));assert.equal(material.premultipliedAlpha,true);assert.equal(material.blendSrc,THREE.OneFactor);assert.equal(material.blendDst,THREE.OneMinusSrcAlphaFactor);material.dispose();
  const plane=field.materials.find(material=>material.native.shader==='Shader Graphs/fxs_BG_ple_001'),custom=createNativeAppearanceMaterial(THREE,plane,{texture});assert.equal(custom.premultipliedAlpha,false);custom.dispose();
});

test('texture sampling respects explicit original color space ahead of legacy normal-map defaults',()=>{
  assert.equal(nativeTextureColorSpace(THREE,{color_space:'srgb'}),THREE.SRGBColorSpace);assert.equal(nativeTextureColorSpace(THREE,{color_space:'linear'}),THREE.NoColorSpace);assert.equal(nativeTextureColorSpace(THREE,{color_space:'srgb'},{normal:true}),THREE.SRGBColorSpace);assert.equal(nativeTextureColorSpace(THREE,{}, {normal:true}),THREE.NoColorSpace);
  const graph=field.materials.find(material=>material.native.shader==='Shader Graphs/fxs_BG_ple_001');assert.equal(graph.textures.color.native_color_space,1);assert.equal(graph.textures.color.color_space,'srgb');
});

test('all actual shared AvatarShader1 materials bind their original rim and shadow-brightness values',()=>{
  let count=0,models=0;
  for(const directory of fs.readdirSync(new URL('../../../clients/web/assets/mac-appearance/mate/models/',import.meta.url))){
    const file=new URL(`../../../clients/web/assets/mac-appearance/mate/models/${directory}/model.json`,import.meta.url);if(!fs.existsSync(file))continue;
    const model=JSON.parse(fs.readFileSync(file,'utf8'));let used=false;
    for(const data of model.materials){if(data.native.shader!=='Shader Graphs/AvatarShader1')continue;
      const material=createNativeAppearanceMaterial(THREE,data,{texture}),shader={uniforms:{},fragmentShader:THREE.ShaderLib.standard.fragmentShader};material.onBeforeCompile(shader);
      assert.deepEqual(shader.uniforms.nativeRimColor.value.toArray(),data.native.colors._RimLightColor.slice(0,3));assert.equal(shader.uniforms.nativeRimThickness.value,data.native.floats._RimLightThickness);assert.equal(shader.uniforms.nativeShadowBrightness.value,data.native.floats._ShadowBrightness);assert.equal(material.alphaTest,.5);
      assert.ok(shader.fragmentShader.indexOf('nativeRimGeometricNormal = normal')<shader.fragmentShader.indexOf('#include <normal_fragment_maps>'));assert.match(shader.fragmentShader,/isOrthographic \? vec3\(0\.0, 0\.0, 1\.0\) : normalize\(vViewPosition\)/);assert.match(shader.fragmentShader,/totalEmissiveRadiance \+= nativeRimEmission/);
      count++;used=true;material.dispose();
    }if(used)models++;
  }
  assert.equal(count,542);assert.equal(models,78);
});
test('the rim fragment preserves the compiled Metal offset and leaves distinct skin shaders untouched',()=>{
  const evidence=JSON.parse(fs.readFileSync(new URL('../fixtures/native-avatar-shader1-rim.json',import.meta.url),'utf8'));
  assert.match(evidence.excerpt,/log2\(u_xlat0\.x\)/);assert.match(evidence.excerpt,/u_xlat0\.x \* UnityPerMaterial\._RimLightThickness/);assert.match(evidence.excerpt,/exp2\(u_xlat0\.x\)/);assert.match(evidence.excerpt,/\+ -0\.217637643/);assert.match(evidence.excerpt,/fma\(u_xlat0\.x, 2\.0, 0\.217637643\)/);
  const model=JSON.parse(fs.readFileSync(new URL('../../../clients/web/assets/mac-appearance/mate/models/1003003/model.json',import.meta.url),'utf8'));
  for(const data of model.materials.filter(x=>x.native.shader==='Shader Graphs/M13671_AvatarSkinShader')){
    const material=createNativeAppearanceMaterial(THREE,data,{texture}),shader={uniforms:{},fragmentShader:THREE.ShaderLib.standard.fragmentShader};material.onBeforeCompile(shader);assert.equal(shader.uniforms.nativeRimColor,undefined);assert.equal(material.userData.nativeRimUniforms,undefined);material.dispose();
  }
});
