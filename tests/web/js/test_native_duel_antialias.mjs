import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import { mountNativeDuelAntialias, nativeAntialiasMode, nativeTemporalChangeDetector } from '../../../clients/web/native-duel-antialias.js';

globalThis.Image = class { set src(value) { this.source = value; queueMicrotask(() => this.onload?.()); } };

function harness(mode) {
  const scene = new THREE.Scene(), background = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 16/9, .1, 2000), backgroundCamera = new THREE.OrthographicCamera(-1,1,1,-1,0,2);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  scene.add(mesh); const calls = [];
  const renderer = {
    autoClear: false, outputColorSpace: THREE.SRGBColorSpace, toneMapping: THREE.NoToneMapping, toneMappingExposure: 1,
    ratio: 1, width: 320, height: 180, target: null, color: new THREE.Color(0xb9d3df), alpha:1,
    getPixelRatio() { return this.ratio; }, getSize(target) { return target.set(this.width, this.height); },
    getClearColor(target) { return target.copy(this.color); }, getClearAlpha() { return this.alpha; },
    setClearColor(color,alpha=1) { this.color.set(color);this.alpha=alpha; },
    getRenderTarget() { return this.target; }, setRenderTarget(target) { this.target = target; },
    clear() { calls.push({kind:'clear',target:this.target,color:this.color.getHex()}); }, clearDepth() { calls.push({kind:'depth'}); },
    render(drawScene, drawCamera) { calls.push({kind: drawScene === scene ? 'scene' : drawScene === background ? 'background' : 'quad', target:this.target,view:drawCamera?.view ? {...drawCamera.view} : null}); },
  };
  const aa = mountNativeDuelAntialias(renderer,scene,camera,background,backgroundCamera,mode);
  return { aa, renderer, scene, camera, background, backgroundCamera, mesh, calls };
}

// Execute the shipped pass/CopyShader draw order with RGBA pixels and its real
// premultiplied additive blend equation. Three's GPU is replaced, not the TAA
// sampling or hold/accumulation logic; probes cover background, card and glow.
function pixelHarness() {
  const h=harness(0),pixels=new Map(),draw=h.renderer.render.bind(h.renderer),clear=h.renderer.clear.bind(h.renderer),
    background=[.08,.2,.45,1];let probes=[[...background],[.12,.06,.025,1],[.38,.18,.05,1]];
  const output=value=>{const color=new THREE.Color().fromArray(value).convertLinearToSRGB();return [...color.toArray(),value[3]];};
  h.renderer.clear=()=>{clear();pixels.set(h.renderer.target,probes.map(()=>[...h.renderer.color.toArray(),h.renderer.alpha]));};
  h.renderer.render=(scene,camera)=>{
    draw(scene,camera);const target=h.renderer.target;
    if(scene===h.background){pixels.set(target,probes.map(()=>target? [...background]:output(background)));return;}
    if(scene===h.scene){pixels.set(target,probes.map(value=>target?[...value]:output(value)));return;}
    const material=scene.material,uniforms=material.uniforms,texture=uniforms.tDiffuse?.value;
    assert.ok(texture?.renderTarget,'each full-screen pass reads its actual source render target');
    const source=pixels.get(texture.renderTarget),weight=uniforms.opacity?.value??1,
      contribution=source.map(value=>value.map(channel=>channel*weight));
    if(material.transparent&&material.blending===THREE.AdditiveBlending&&material.premultipliedAlpha) {
      const previous=pixels.get(target);pixels.set(target,contribution.map((value,index)=>value.map((channel,component)=>channel+previous[index][component])));
    } else pixels.set(target,material.defines.SRGB_TRANSFER!==undefined?contribution.map(output):contribution);
  };
  return {...h,pixels,get probes(){return probes;},set probes(value){probes=value;},output};
}

test('off uses the original composited canvas and never allocates a pass', () => {
  for (const value of [undefined, -1, 6, 'bad', 1.5]) assert.equal(nativeAntialiasMode(value), 0);
  const h=harness(0);h.aa.render();
  assert.deepEqual(h.calls.map(call=>call.kind),['clear','background','depth','scene']);
  assert.deepEqual(h.aa.passes,[]);h.aa.dispose();
});

test('FXAA operates after output conversion and renders to the existing screen target', () => {
  const h=harness(1);assert.deepEqual(h.aa.passes.map(pass=>pass.constructor.name),['CompositionPass','OutputPass','FXAAPass']);
  h.aa.resize();h.aa.render(.016);
  assert.deepEqual(h.calls.slice(0,4).map(call=>call.kind),['clear','background','depth','scene']);
  assert.equal(h.calls.at(-1).kind,'quad');assert.equal(h.calls.at(-1).target,null);
  assert.deepEqual(h.aa.passes[2].material.uniforms.resolution.value.toArray(),[1/320,1/180]);h.aa.dispose();
});

test('SMAA presets execute real edge weights and blend passes before output conversion', () => {
  for (const [mode,threshold,steps] of [[2,'0.15','4'],[3,'0.1','8'],[4,'0.1','16']]) {
    const h=harness(mode),smaa=h.aa.passes[1];
    assert.deepEqual(h.aa.passes.map(pass=>pass.constructor.name),['CompositionPass','SMAAPass','OutputPass']);
    assert.equal(smaa._materialEdges.defines.SMAA_THRESHOLD,threshold);
    assert.equal(smaa._materialWeights.defines.SMAA_MAX_SEARCH_STEPS,steps);
    h.aa.render(.016);assert.equal(h.calls.filter(call=>call.kind==='quad').length,4);
    assert.equal(h.calls.find(call=>call.kind==='clear'&&call.target===smaa._edgesRT).color,0);
    assert.equal(h.calls.at(-1).target,null);assert.equal(smaa._areaTexture.image.source.startsWith('data:image/png;base64,'),true);
    h.aa.dispose();
  }
});

test('TAA uses current-frame AA for motion and accumulates actual jittered compositions after settling', () => {
  const h=harness(5),taa=h.aa.passes[0];
  assert.deepEqual(h.aa.passes.map(pass=>pass.constructor.name),['TAARenderPass','OutputPass']);
  h.aa.render(.016);assert.equal(taa.accumulateIndex,-1);
  const first=h.calls.filter(call=>call.kind==='scene');assert.equal(first.length,2);
  assert.ok(first.some(call=>call.view?.offsetX!==0));assert.equal(h.camera.view.enabled,false);
  for(let i=0;i<h.calls.length;i++)if(h.calls[i].kind==='scene')assert.deepEqual(h.calls.slice(i-2,i).map(call=>call.kind),['background','depth']);
  h.calls.length=0;h.aa.render(.016);assert.equal(taa.accumulateIndex,2);assert.equal(h.calls.filter(call=>call.kind==='scene').length,4);
  h.calls.length=0;h.aa.render(.016);assert.equal(taa.accumulateIndex,4);assert.equal(h.calls.filter(call=>call.kind==='scene').length,2);
  h.calls.length=0;h.mesh.position.x=2;h.aa.render(.016);assert.equal(taa.accumulateIndex,-1);assert.equal(h.calls.filter(call=>call.kind==='scene').length,2);
  assert.equal(h.calls.at(-1).target,null);h.aa.dispose();
});

test('switching a bright native canvas to TAA preserves background, card and selected-glow luminance through every accumulation weight',()=>{
  const h=pixelHarness(),close=(actual,expected)=>{
    for(let pixel=0;pixel<expected.length;pixel++)for(let channel=0;channel<4;channel++)assert.ok(Math.abs(actual[pixel][channel]-expected[pixel][channel])<1e-8,
      `pixel ${pixel} channel ${channel}: ${actual[pixel][channel]} must retain ${expected[pixel][channel]}`);
  };
  h.aa.render();const before=h.pixels.get(null);h.aa.setMode(5);
  for(let frame=0;frame<18;frame++) {
    h.aa.render();const outputPass=h.aa.passes.at(-1),linear=h.pixels.get(outputPass.uniforms.tDiffuse.value.renderTarget);
    close(linear,h.probes);close(h.pixels.get(null),before);
  }
  assert.equal(h.aa.passes[0].accumulateIndex,32);
  h.probes=[[.08,.2,.45,1],[.03,.12,.07,1],[.52,.31,.08,1]];h.mesh.position.x=1;h.aa.render();
  close(h.pixels.get(h.aa.passes.at(-1).uniforms.tDiffuse.value.renderTarget),h.probes);assert.equal(h.aa.passes[0].accumulateIndex,-1);
  const changed=h.pixels.get(null);h.aa.setMode(0);h.aa.render();close(h.pixels.get(null),changed);
  h.aa.setMode(5);h.aa.render();close(h.pixels.get(null),changed);assert.equal(h.renderer.color.getHex(),0xb9d3df,'the ordinary canvas clear colour is retained');h.aa.dispose();
});

test('temporal invalidation includes camera, texture arrival, morphs and native shader time', () => {
  const h=harness(0),changed=nativeTemporalChangeDetector(h.scene,h.camera,h.background);
  assert.equal(changed(),true);assert.equal(changed(),false);
  h.camera.position.x=2;assert.equal(changed(),true);assert.equal(changed(),false);
  h.mesh.morphTargetInfluences=[.5];assert.equal(changed(),true);
  h.mesh.material.map=new THREE.Texture();h.mesh.material.map.needsUpdate=true;assert.equal(changed(),true);
  h.mesh.material.uniforms={nativeTime:{value:1}};assert.equal(changed(),true);h.mesh.material.uniforms.nativeTime.value=2;assert.equal(changed(),true);h.aa.dispose();
});

test('temporal invalidation detects same-version card textures, UV changes, material visibility and skinning', () => {
  const h=harness(0),changed=nativeTemporalChangeDetector(h.scene,h.camera,h.background),
    front=new THREE.Texture(),back=new THREE.Texture();
  front.needsUpdate=true;back.needsUpdate=true;
  h.mesh.material.map=front;changed();assert.equal(changed(),false);
  assert.equal(front.version,back.version);
  const version=h.mesh.material.version;
  h.mesh.material.map=back;assert.equal(h.mesh.material.version,version);
  assert.equal(changed(),true,'a front/back change cannot retain samples of the earlier face');assert.equal(changed(),false);
  back.offset.x=.25;assert.equal(changed(),true);assert.equal(changed(),false);
  h.mesh.material.visible=false;assert.equal(changed(),true);assert.equal(changed(),false);
  const bone=new THREE.Bone();h.mesh.add(bone);h.mesh.skeleton=new THREE.Skeleton([bone]);
  changed();assert.equal(changed(),false);bone.rotation.z=.5;
  assert.equal(changed(),true,'a skinned pose changes without moving its parent mesh');
  h.aa.dispose();
});

test('temporal invalidation includes background cameras, background textures and shader array/sampler uniforms', () => {
  const h=harness(0),changed=nativeTemporalChangeDetector(h.scene,h.camera,h.background,h.backgroundCamera);
  changed();assert.equal(changed(),false);
  h.backgroundCamera.position.x=.25;assert.equal(changed(),true);assert.equal(changed(),false);
  h.background.background=new THREE.Color(.1,.2,.3);assert.equal(changed(),true);assert.equal(changed(),false);
  h.background.background.g=.8;assert.equal(changed(),true);assert.equal(changed(),false);
  const first=new THREE.Texture(),second=new THREE.Texture();first.needsUpdate=true;second.needsUpdate=true;
  h.scene.background=first;changed();assert.equal(changed(),false);
  h.scene.background=second;assert.equal(changed(),true);assert.equal(changed(),false);
  h.mesh.material=new THREE.ShaderMaterial({uniforms:{offsets:{value:new Float32Array([0,1])},picture:{value:first}}});
  changed();assert.equal(changed(),false);
  h.mesh.material.uniforms.offsets.value[1]=2;assert.equal(changed(),true);assert.equal(changed(),false);
  h.mesh.material.uniforms.picture.value=second;assert.equal(changed(),true);assert.equal(changed(),false);
  second.center.x=.5;assert.equal(changed(),true);assert.equal(changed(),false);
  h.aa.dispose();
});

test('temporal invalidation detects deck instance counts, matrix/color uploads and geometry indices without a mesh transform change', () => {
  const h=harness(0),deck=new THREE.InstancedMesh(new THREE.PlaneGeometry(),new THREE.MeshBasicMaterial(),3),
    changed=nativeTemporalChangeDetector(h.scene,h.camera,h.background);
  h.scene.add(deck);changed();assert.equal(changed(),false);
  const world=deck.matrixWorld.clone();deck.count=2;
  assert.equal(changed(),true,'removing the drawn deck top changes pixels without moving the mesh');assert.equal(changed(),false);
  deck.setMatrixAt(0,new THREE.Matrix4().makeTranslation(0,.5,0));deck.instanceMatrix.needsUpdate=true;
  assert.equal(changed(),true);assert.equal(changed(),false);
  deck.setColorAt(0,new THREE.Color(.2,.4,.6));deck.instanceColor.needsUpdate=true;
  assert.equal(changed(),true);assert.equal(changed(),false);
  deck.instanceColor.setXYZ(0,.6,.4,.2);deck.instanceColor.needsUpdate=true;
  assert.equal(changed(),true);assert.equal(changed(),false);
  deck.geometry.index.array[0]=1;deck.geometry.index.needsUpdate=true;
  assert.equal(changed(),true,'index uploads change rendered triangles independently of vertex attributes');assert.equal(changed(),false);
  assert.ok(deck.matrixWorld.equals(world));h.aa.dispose();
});

test('visible video textures cannot reuse temporal history before their next GPU upload', () => {
  const h=harness(0),changed=nativeTemporalChangeDetector(h.scene,h.camera,h.background),
    video=new THREE.Texture();video.isVideoTexture=true;
  h.mesh.material.map=video;changed();
  assert.equal(changed(),true,'a video can change pixels during render without a prior version increment');
  h.mesh.visible=false;changed();assert.equal(changed(),false,'a hidden video does not stop static accumulation');
  h.mesh.visible=true;h.mesh.material.opacity=0;changed();assert.equal(changed(),false);
  h.aa.dispose();
});

test('explicit dynamic frames and invalidation discard history even when rendered pixels change outside the scene snapshot', () => {
  const h=pixelHarness();h.aa.setMode(5);
  for(let frame=0;frame<18;frame++)h.aa.render();
  const taa=h.aa.passes[0];assert.equal(taa.accumulateIndex,32);
  h.probes=[[.08,.2,.45,1],[.03,.12,.07,1],[.52,.31,.08,1]];
  h.aa.render(.016,{isDynamic:true});assert.equal(taa.accumulateIndex,-1);
  assert.deepEqual(h.pixels.get(h.aa.passes.at(-1).uniforms.tDiffuse.value.renderTarget),h.probes);
  h.aa.render(.016,{isDynamic:true});assert.equal(taa.accumulateIndex,-1);
  h.aa.render();assert.equal(taa.accumulateIndex,-1,'the first stopped frame establishes the new baseline');
  h.aa.render();assert.equal(taa.accumulateIndex,2);
  h.aa.invalidate();h.calls.length=0;h.aa.render();
  assert.equal(taa.accumulateIndex,-1);assert.equal(h.calls.filter(call=>call.kind==='scene').length,2);
  h.aa.render();assert.equal(taa.accumulateIndex,2);h.aa.dispose();
});

test('known dynamic frames skip full snapshots and rebuild a settled baseline before reusing temporal samples', () => {
  for (const finalPosition of [0,2]) {
    const h=pixelHarness();h.aa.setMode(5);
    for(let frame=0;frame<18;frame++)h.aa.render();
    const taa=h.aa.passes[0],traverse=h.scene.traverse.bind(h.scene);let snapshots=0;
    h.scene.traverse=visitor=>{snapshots++;traverse(visitor);};
    h.mesh.position.x=1;h.aa.render(.016,{isDynamic:true});
    h.mesh.position.x=finalPosition;h.probes=[[.08,.2,.45,1],[.07,.31,.05,1],[.16,.07,.21,1]];
    h.aa.render(.016,{isDynamic:true});
    assert.equal(snapshots,0,'known dynamic frames bypass the detector traversal');assert.equal(taa.accumulateIndex,-1);
    h.aa.render();assert.equal(snapshots,1);assert.equal(taa.accumulateIndex,-1,'even a round trip to the old pose starts with current-frame samples');
    assert.deepEqual(h.pixels.get(h.aa.passes.at(-1).uniforms.tDiffuse.value.renderTarget),h.probes);
    h.aa.render();assert.equal(snapshots,2);assert.equal(taa.accumulateIndex,2,'the second stopped frame compares against the refreshed final pose');
    h.aa.render();assert.equal(taa.accumulateIndex,4);h.aa.dispose();
  }
});

test('TAA invalidates live compiled card-glow and attack-ribbon time while hidden or zero-opacity uniforms permit static accumulation',()=>{
  for(const name of ['nativeGlowTime','nativeArrowTime']) {
    const h=harness(5),taa=h.aa.passes[0],time={value:0};h.mesh.material.transparent=true;h.mesh.material.opacity=.5;
    h.mesh.material.userData.nativeTemporalUniforms={[name]:time};
    h.mesh.material.onBeforeCompile=shader=>{shader.uniforms[name]=time;};
    h.aa.render();h.aa.render();h.aa.render();assert.equal(taa.accumulateIndex,4);
    time.value=1;h.aa.render();assert.equal(taa.accumulateIndex,-1,'a moving compiled shader discards the previous pose');
    h.aa.render();assert.equal(taa.accumulateIndex,2);
    h.mesh.material.opacity=0;h.aa.render();time.value=2;h.aa.render();assert.equal(taa.accumulateIndex,2,'invisible card glow does not invalidate every idle frame');
    h.mesh.material.opacity=.5;h.mesh.parent.visible=false;h.aa.render();time.value=3;h.aa.render();assert.equal(taa.accumulateIndex,2,'a hidden parent excludes its compiled shader time');
    h.mesh.parent.visible=true;h.aa.render();assert.equal(taa.accumulateIndex,-1);h.aa.dispose();
  }
});

test('a failed TAA sample restores the target, clear state and original camera view before a successful retry or mode change',()=>{
  for(const retryMode of [5,0]) {
    const h=harness(5),taa=h.aa.passes[0],render=h.renderer.render.bind(h.renderer),originalProjection=h.camera.projectionMatrix.clone(),failure=new Error('failed jitter sample');
    h.aa.render();h.aa.render();h.aa.render();assert.equal(taa.accumulateIndex,4);
    let failed=false;h.renderer.render=(scene,camera)=>{
      if(!failed&&scene===h.scene&&camera.view?.enabled){failed=true;throw failure;}
      render(scene,camera);
    };
    assert.throws(()=>h.aa.render(),error=>error===failure);assert.equal(taa.accumulateIndex,-1);
    assert.equal(h.renderer.target,null);assert.equal(h.renderer.autoClear,false);assert.equal(h.renderer.color.getHex(),0xb9d3df);
    assert.ok(!h.camera.view?.enabled);assert.ok(h.camera.projectionMatrix.equals(originalProjection));
    h.renderer.render=render;h.aa.setMode(retryMode);h.calls.length=0;h.aa.render();
    assert.equal(h.calls.at(-1).target,null);if(retryMode===5)assert.equal(taa.accumulateIndex,-1,'a failed sample retries only the current pose');h.aa.dispose();
  }
});

test('resize updates TAA hold/sample targets and mode changes dispose all resources', () => {
  const h=harness(5),taa=h.aa.passes[0];h.aa.render(.016);h.aa.render(.016);
  h.renderer.ratio=2;h.renderer.width=640;h.renderer.height=360;h.aa.resize();
  assert.equal(taa._holdRenderTarget.width,1280);assert.equal(taa._sampleRenderTarget.height,720);assert.equal(taa.accumulateIndex,-1);
  let released=0;for(const target of [taa._holdRenderTarget,taa._sampleRenderTarget])target.addEventListener('dispose',()=>released++);
  h.aa.setMode(0);assert.equal(released,2);assert.equal(h.aa.mode,0);assert.deepEqual(h.aa.passes,[]);
  h.calls.length=0;h.aa.render();assert.deepEqual(h.calls.map(call=>call.kind),['clear','background','depth','scene']);
  h.aa.dispose();h.aa.dispose();h.calls.length=0;h.aa.render();assert.equal(h.calls.length,0);
});
