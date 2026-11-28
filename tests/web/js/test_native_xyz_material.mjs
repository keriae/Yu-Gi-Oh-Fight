import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {NATIVE_XYZ_MATERIAL} from '../../../clients/web/assets/mac-duel-effects/xyz-material-data.js';
import {NATIVE_XYZ_CORE_SOURCE,configureNativeXyzCoreMaterial,updateNativeXyzCoreMaterial,nativeXyzCoreSupported} from '../../../clients/web/native-xyz-material.js';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';

const data=NATIVE_XYZ_MATERIAL.variants.XYZTrailFieldCard01,
  manifest=JSON.parse(fs.readFileSync(new URL('../../../clients/web/assets/mac-duel-effects/xyz-material-manifest.json',import.meta.url),'utf8')),
  core=data.trails.find(trail=>trail.shader.kind==='xyz-core'),hash=payload=>createHash('sha256').update(payload).digest('hex');

test('native XYZ material retains its in-place card activation, compression burst and upward ribbons',()=>{
  assert.equal(NATIVE_XYZ_MATERIAL.rate,60);
  assert.equal(data.duration,1133.333333);
  assert.equal(data.renderers.length,3);assert.equal(Object.keys(data.geometries).length,3);
  assert.equal(data.layers.length,1);assert.equal(data.trails.length,2);
  assert.equal(data.tracks.length,1);assert.equal(data.tracks[0].property,'active');
  assert.equal(data.nodes[data.tracks[0].node].name,'DummyCard01');
  assert.deepEqual(data.tracks[0].intervals,[[0,83.333333]],'the source card never follows an Extra deck position curve');
  const highlight=data.layers[0];
  assert.equal(highlight.name,'CardHL');assert.equal(highlight.billboard,false,'the highlight keeps its original Local alignment');
  assert.deepEqual(highlight.control,{start:0,end:500,active:true});
  assert.ok(highlight.scales[0][0]>16);assert.equal(highlight.scales.at(-1)[0],0);
  for(const trail of data.trails) {
    assert.equal(trail.delay,133.333333);assert.equal(trail.lifetime,400.000006);
    assert.equal(trail.trailLifetime,335.999995,'Unity trail lifetime is relative to its particle lifetime');
    assert.equal(trail.speed,501);assert.equal(trail.baseSpeed,500);assert.equal(trail.radialSpeed,1);
    assert.deepEqual(trail.births,[0]);assert.equal(trail.widths.length,33);assert.equal(trail.colors.length,33);
    assert.equal(trail.lifeColors.length,33);assert.equal(trail.widths[0],2);assert.ok(trail.widths.at(-1)<1.36);
    assert.equal(trail.textureMode,0);assert.equal(trail.ratio,1);assert.equal(trail.minVertexDistance,.2);
    const rotation=data.nodes[trail.node].rotation;assert.ok(rotation[0]<-.7071&&rotation[3]>.7071);
  }
  assert.equal(data.trails[0].dieWithParticles,false);assert.equal(core.dieWithParticles,true);
  assert.deepEqual(data.trails[0].colors[0],[2,1.994558,.726416,.50393]);
  assert.deepEqual(core.colors[0],[1,1,1,1]);
});

test('XYZ exports and uppercase material sound agree with the installed source and audio bus manifests',()=>{
  assert.equal(hash(fs.readFileSync(new URL('../../../'+data.source_bundle,import.meta.url))),data.source_sha256);
  for(const item of [...manifest.items,manifest.audio])
    assert.equal(hash(fs.readFileSync(new URL('../../../clients/web'+item.path,import.meta.url))),item.sha256);
  const referenced=new Set([...data.layers,...data.trails,...data.renderers].map(value=>value.texture).filter(Boolean));
  assert.deepEqual(new Set(manifest.items.map(item=>item.path)),referenced);
  for(const name of ['mac-duel-audio.manifest.json','mac-duel-sounds.manifest.json']) {
    const installed=JSON.parse(fs.readFileSync(new URL('../../../clients/web/assets/'+name,import.meta.url),'utf8'));
    assert.equal(installed.sounds.SE_SUMMON_XYZ_MATERIAL,NATIVE_XYZ_MATERIAL.sound);
    const item=installed.items.find(item=>item.event==='SE_SUMMON_XYZ_MATERIAL');
    assert.equal(item.sha256,manifest.audio.sha256);assert.ok(item.duration>1.99&&item.duration<2.01);
  }
  assert.equal(core.shader.name,NATIVE_XYZ_CORE_SOURCE.shader);
  assert.equal(core.shader.compressedSha256,NATIVE_XYZ_CORE_SOURCE.compressedSha256);
  assert.equal(core.shader.decodedSha256,NATIVE_XYZ_CORE_SOURCE.decodedSha256);
  assert.equal(core.shader.fragmentSha256,NATIVE_XYZ_CORE_SOURCE.fragmentSha256);
});

test('XYZ core material keeps the original texture, timing and noise shader and declines unsupported source changes',()=>{
  const texture=new THREE.Texture(),material=new THREE.MeshBasicMaterial({map:texture});
  assert.equal(nativeXyzCoreSupported(core),true);
  assert.equal(configureNativeXyzCoreMaterial(material,core),true);
  const shader={uniforms:{},vertexShader:THREE.ShaderLib.basic.vertexShader,fragmentShader:THREE.ShaderLib.basic.fragmentShader};
  material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.nativeXyzTexture.value,texture);
  assert.deepEqual(shader.uniforms.nativeXyzTextureST.value,[1.89,1,0,0]);
  assert.equal(updateNativeXyzCoreMaterial(material,133.333333),true);
  assert.ok(Math.abs(shader.uniforms.nativeXyzTime.value-.133333333)<1e-10);
  assert.ok(shader.vertexShader.includes('nativeXyzView=projectionMatrix[3][3]'));
  assert.ok(shader.fragmentShader.includes('nativeXyzZeroDensityAlpha()'));
  assert.ok(!shader.fragmentShader.includes('#include <colorspace_fragment>'));
  const changed=structuredClone(core);changed.shader.floats._CellDensity01=2;
  assert.equal(configureNativeXyzCoreMaterial(new THREE.MeshBasicMaterial(),changed),false);
  assert.equal(updateNativeXyzCoreMaterial(new THREE.MeshBasicMaterial(),1),false);
  material.dispose();texture.dispose();
});

test('the real XYZ core fragment compiles on WebGL and preserves native transparency and moving view-space color',async t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-xyz-material-gpu-')),fixture=path.join(folder,'fixture.html'),
    three=new URL('../../../clients/web/lib/three/three.module.min.js',import.meta.url).href,
    shaderModule=new URL('../../../clients/web/native-xyz-material.js',import.meta.url).href,
    dataModule=new URL('../../../clients/web/assets/mac-duel-effects/xyz-material-data.js',import.meta.url).href;
  fs.writeFileSync(fixture,`<!doctype html><html><body><pre id="xyz-gpu-result"></pre><script type="module">
import * as THREE from ${JSON.stringify(three)};
import {configureNativeXyzCoreMaterial,updateNativeXyzCoreMaterial} from ${JSON.stringify(shaderModule)};
import {NATIVE_XYZ_MATERIAL} from ${JSON.stringify(dataModule)};
const errors=[];console.error=(...values)=>errors.push(values.map(String).join(' '));
try {
  const renderer=new THREE.WebGLRenderer({alpha:true,antialias:false,preserveDrawingBuffer:true});
  renderer.setSize(32,32);renderer.setClearColor(0,0);
  const texture=new THREE.DataTexture(new Uint8Array([255,255,255,255]),1,1,THREE.RGBAFormat);texture.needsUpdate=true;
  const material=new THREE.MeshBasicMaterial({map:texture,color:0xffffff,transparent:true,blending:THREE.NoBlending});
  configureNativeXyzCoreMaterial(material,NATIVE_XYZ_MATERIAL.variants.XYZTrailFieldCard01.trails.find(trail=>trail.shader.kind==='xyz-core'));
  const scene=new THREE.Scene(),mesh=new THREE.Mesh(new THREE.PlaneGeometry(4,4),material);
  scene.add(mesh);const camera=new THREE.PerspectiveCamera(45,1,.1,100);camera.position.z=5;
  const samples=[];
  for(const time of [0,500,1000]) {
    updateNativeXyzCoreMaterial(material,time);renderer.render(scene,camera);
    const gl=renderer.getContext(),pixel=new Uint8Array(4);gl.readPixels(16,16,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
    samples.push({time,pixel:[...pixel],error:gl.getError()});
  }
  document.querySelector('#xyz-gpu-result').textContent=JSON.stringify([{errors,samples}]);
  mesh.geometry.dispose();material.dispose();texture.dispose();renderer.dispose();
}catch(error){document.querySelector('#xyz-gpu-result').textContent=JSON.stringify([{failure:String(error),errors}]);}
</script></body></html>`);
  try {
    const output=await dumpChromiumDOM(fixture,{resultId:'xyz-gpu-result',signal:t.signal,
      spawnBrowser:(browser,args,options)=>spawn(browser,args.filter(arg=>arg!=='--disable-gpu').concat([
        '--use-angle=swiftshader','--enable-unsafe-swiftshader','--virtual-time-budget=1000']),options)}),
      result=JSON.parse(output.match(/<pre id="xyz-gpu-result">(.*?)<\/pre>/s)[1])[0];
    assert.equal(result.failure,undefined);assert.deepEqual(result.errors,[]);
    for(const sample of result.samples) {
      assert.equal(sample.error,0);assert.ok(sample.pixel[0]>240);assert.equal(sample.pixel[2],0);
      assert.ok(sample.pixel[3]>=92&&sample.pixel[3]<=96,'native zero-density Voronoi alpha stays near .3688');
    }
    assert.ok(new Set(result.samples.map(sample=>sample.pixel[1])).size>1,'view-space noise changes the yellow/orange core over time');
  } finally {fs.rmSync(folder,{recursive:true,force:true});}
});
