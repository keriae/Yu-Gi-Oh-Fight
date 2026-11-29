import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {NATIVE_SUMMON_LANDING} from '../../../clients/web/assets/mac-duel-effects/summon-landing-data.js';
import {nativeSummonLandingSpec,nativeSummonEventContext,nativeSummonLayerPose} from '../../../clients/web/duel-native-motion.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const families=[['Link',0x4000000],['Fusion',0x40],['Synchro',0x2000],['Xyz',0x800000],['Ritual',0x80]];
test('native material gating distinguishes each summon family from reviving the same monster',()=>{
  for(const [family,type] of families) {
    const card={type,level:2,rank:2,link:2,position:1};
    assert.equal(nativeSummonLandingSpec(card,'special',false,{materialCount:2}).family,family);
    assert.equal(nativeSummonLandingSpec(card,'special').family,'Special');
    assert.equal(nativeSummonLandingSpec(card,'special',false,{pendulum:true}).family,'Pendulum');
    assert.equal(nativeSummonLandingSpec(card,'special',false,{materialCount:1,pendulum:true}).family,family);
  }
  assert.equal(nativeSummonLandingSpec({type:0x4000000|0x40},'special',false,{materialCount:1}).family,'Link');
});
test('native S1/S2 thresholds, separate camera/card shakes and defence follow DuelMessage',()=>{
  for(const [level,family,variant,shake] of [[4,'Hand','Hand',0],[5,'Advance','Advance_s1',1],[6,'Advance','Advance_s1',1],[7,'Advance','Advance_s2',2]]) {
    const spec=nativeSummonLandingSpec({level,position:1});
    assert.equal(spec.family,family);assert.equal(spec.variant,variant);assert.equal(spec.shakeLevel,shake);assert.equal(spec.duration,1000);
  }
  assert.equal(nativeSummonLandingSpec({level:4},'normal',true).shakeLevel,1);
  const special=nativeSummonLandingSpec({level:4,position:4},'special');
  assert.equal(special.shakeLevel,0);assert.deepEqual(special.cameraShake,{duration:200,strength:.5,vibrato:50});
  assert.equal(special.effectRotation,Math.PI/2);assert.equal(special.impactRotation,Math.PI/2);
  const high=nativeSummonLandingSpec({type:0x800000,rank:4,level:4},'special',false,{materialCount:1});
  assert.equal(high.variant,'Xyz_s2');assert.equal(high.sound,'SE_LAND_XYZ_HIGH');assert.equal(high.shakeLevel,2);
  assert.deepEqual(high.cameraShake,{duration:400,strength:5,vibrato:100});
  const normal=nativeSummonLandingSpec({level:5,position:4});
  assert.equal(normal.effectRotation,0);assert.equal(normal.impactRotation,Math.PI/2);
  const defence=nativeSummonLandingSpec({level:4,position:4});
  assert.equal(defence.layers.length,2);assert.ok(defence.layers.every(layer=>layer.transforms.some(node=>node.name==='Root_DEF')));
  assert.deepEqual(nativeSummonLandingSpec({type:0x4000},'special'),{duration:200,shakeLevel:0,landing:false});
  assert.deepEqual(nativeSummonLandingSpec({level:8},'flip'),{duration:200,shakeLevel:0,landing:false});
});
test('public native material moves include XYZ attachment but exclude overlay detachment and non-material moves',()=>{
  const context={},state={turn:1},move=(from,to,extra={})=>nativeSummonEventContext(context,{type:'move',from:{player:0,location:from,sequence:0},to:{player:0,location:to,sequence:0},reason:8,...extra},state);
  move(4,16);move(4,4,{to_overlay:true});move(4,16,{from_overlay:true});move(4,4);move(2,16,{reason:0x800});
  assert.equal(nativeSummonEventContext(context,{type:'summon',kind:'special'},state).materialCount,2);
  assert.equal(nativeSummonEventContext(context,{type:'summon',kind:'special'},state).materialCount,0);
  move(2,16);nativeSummonEventContext(context,{type:'chain_solved'},state);
  assert.equal(nativeSummonEventContext(context,{type:'summon',kind:'special'},state).materialCount,0);
  move(2,16);nativeSummonEventContext(context,{type:'chain_end'},state);
  assert.equal(context.materialCount,0);
});
test('pendulum requires two public face-up scale cards, the native phase, one controller and no chain',()=>{
  const ref=sequence=>({player:0,location:8,sequence}),scale=sequence=>({code:sequence+1,type:0x1000000,position:1,location:8,sequence}),
    state={turn:1,settings:{master_rule:5},players:[{zones:{spell:[scale(0),scale(4)]}},{zones:{spell:[]}}]},
    context={turn:1,phase:4},event={type:'targets',native_message:83,targets:[ref(0),ref(4)]};
  nativeSummonEventContext(context,event,state);assert.equal(context.pendulum,true);
  for(const change of [{phase:8},{chains:1},{}]) {
    const c={turn:1,phase:4,...change};nativeSummonEventContext(c,{...event,native_message:81},state);assert.ok(!c.pendulum);
  }
  for(const c of [{turn:1,phase:8},{turn:1,phase:4,chains:1}]){nativeSummonEventContext(c,event,state);assert.ok(!c.pendulum);}
  const hidden={...state,players:[{zones:{spell:[scale(0),{...scale(4),position:8}]}},state.players[1]]},c={turn:1,phase:4};
  nativeSummonEventContext(c,event,hidden);assert.ok(!c.pendulum);
  nativeSummonEventContext(context,{type:'phase',phase_code:4},{...state,turn:2});assert.equal(context.pendulum,false);
  const legacy={...state,settings:{master_rule:3},players:[{zones:{spell:[scale(6),scale(7)]}},state.players[1]]},l={turn:1,phase:256};
  nativeSummonEventContext(l,{...event,targets:[ref(6),ref(7)]},legacy);assert.equal(l.pendulum,true);
});
test('exported publisher textures and principal weighted particle curves remain traceable and finite',()=>{
  const root=new URL('../../../clients/web/assets/mac-duel-effects/',import.meta.url),manifest=JSON.parse(fs.readFileSync(new URL('summon-landing-manifest.json',root),'utf8'));
  assert.equal(manifest.categories.length,Object.keys(NATIVE_SUMMON_LANDING.categories).length);
  assert.ok(manifest.items.length>0);
  for(const item of manifest.items)assert.equal(crypto.createHash('sha256').update(fs.readFileSync(new URL(item.path,root))).digest('hex'),item.sha256);
  for(const [family,type] of [['Hand',0],...families,['Special',0],['Pendulum',0]])for(const level of [2,8]) {
    const spec=nativeSummonLandingSpec({type,level,position:1},family==='Hand'?'normal':'special',false,{materialCount:families.some(([name])=>family===name)?1:0,pendulum:family==='Pendulum'});
    assert.ok(spec.layers.length);
    for(const layer of spec.layers) {
      assert.ok(['texture','native-texture','native-ring','unsupported'].includes(layer.shader));
      assert.ok(layer.native_shader);
      if(layer.shader==='texture') {
        assert.ok(layer.texture&&layer.material_state);
        assert.equal(layer.material_state.alpha_channel.length,4);
        assert.equal(layer.material_state.texture_scale.length,2);
        assert.ok([layer.material_state.src_blend,layer.material_state.dst_blend].every(value=>Number.isInteger(value)&&value>=0&&value<=10));
      }
      assert.equal(layer.scales.length,33);assert.equal(layer.colors.length,33);assert.equal(layer.particle_colors.length,33);
      const half=nativeSummonLayerPose(layer,layer.delay+layer.lifetime*.5);
      assert.ok([...half.scale,...half.color,...half.particleColor,...half.rotation].every(Number.isFinite));
      assert.equal(half.visible,true);assert.equal(nativeSummonLayerPose(layer,layer.delay+layer.lifetime).visible,false);
    }
  }
});
test('ordered scene events retain native material context and timing without synthesizing unsupported landing shaders',()=>{
  const h=harness(),initial=snapshot({hand:0,monster:true,animations:true});h.scene.update(initial);h.tick(0);
  const from={player:0,location:4,sequence:0},move={id:1,type:'move',from,to:{...from,location:16},reason:8};
  h.scene.update({...initial,events:[move]});h.tick(0);h.tick(1000);
  const card={...initial.players[0].zones.monster[0],type:0x40,level:4},event={id:2,type:'summon',kind:'special',at:from,position:4,card};
  h.scene.update({...initial,events:[move,event]});h.tick(0);
  const expected=NATIVE_SUMMON_LANDING.categories.Fusion_s1.filter(layer=>layer.shader!=='unsupported'&&(!layer.billboard||[0,1,2].includes(layer.alignment))),
    root=h.objects(object=>object.userData.kind==='native-summon-landing')[0];
  assert.equal(!!root,expected.length>0);if(root)assert.equal(root.userData.family,'Fusion');
  const layers=h.objects(object=>object.userData.kind==='native-summon-layer');assert.equal(layers.length,expected.length);
  assert.ok(layers.every(object=>object.material.depthWrite===false&&object.geometry.attributes.position.count>0));
  const before=h.scene.camera.position.clone();h.tick(80);assert.ok(h.scene.camera.position.equals(before),'render camera shake must restore its authored anchor');
  let disposed=0;const unique=new Set(layers.flatMap(object=>[object.geometry,object.material]));
  for(const resource of unique)resource.addEventListener('dispose',()=>disposed++);
  h.scene.update(initial,{seek:true});h.tick(0);assert.equal(h.objects(object=>object.userData.kind==='native-summon-landing').length,0);assert.equal(disposed,unique.size);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='land-fusion-middle').length,1);
  h.scene.dispose();
});
test('token and flip landings allocate no effect while disabled animations retain only the authoritative field',()=>{
  for(const [kind,type] of [['special',0x4000],['flip',0]]) {
    const h=harness(),state=snapshot({hand:0,monster:true,animations:true});h.scene.update(state);h.tick(0);
    h.scene.update({...state,events:[{id:1,type:'summon',kind,card:{type,level:8},at:{player:0,location:4,sequence:0}}]});h.tick(0);
    assert.equal(h.objects(object=>object.userData.kind==='native-summon-landing').length,0);h.scene.dispose();
  }
});
test('two pendulum summons in one authoritative package share the flag, then a same-turn revival uses Special',()=>{
  const h=harness(),base=snapshot({hand:0,monster:false,animations:true});base.revision=1;base.phase_code=4;
  base.players[0].zones.spell=[0,4].map(sequence=>({code:sequence+1,type:0x1000000,position:1,location:8,sequence}));
  h.scene.update(base);h.tick(0);
  const at=sequence=>({player:0,location:4,sequence}),card=sequence=>({code:20+sequence,type:0x1000000,level:4,position:1,...at(sequence)}),
    events=[{id:1,type:'targets',native_message:83,targets:[0,4].map(sequence=>({player:0,location:8,sequence}))},
      ...[0,1].map(sequence=>({id:2+sequence,type:'summon',kind:'special',at:at(sequence),card:card(sequence),position:1}))],
    first={...base,revision:2,events};
  h.scene.update(first);h.tick(1000);h.tick(2000);h.tick(0);h.tick(1000);
  const played=()=>h.callbacks.sound.map(([name])=>name).filter(name=>name.startsWith('land-'));
  assert.deepEqual(played(),['land-pendulum-middle','land-pendulum-middle']);
  const revive={id:4,type:'summon',kind:'special',at:at(2),card:{...card(2),type:0x40},position:1};
  h.scene.update({...first,revision:3,events:[...events,revive]});h.tick(1000);
  assert.deepEqual(played(),['land-pendulum-middle','land-pendulum-middle','land-normal-middle']);h.scene.dispose();
});

test('placement clicks retain their native response without adding a Web diffusion ring',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true,prompt:{id:'place',kind:18,min:1,max:1,actions:[{id:'monster-2',player:0,location:4,sequence:2}]}});
  h.scene.update(base);h.tick(0);
  const rings=()=>h.objects(object=>object.geometry?.type==='RingGeometry').length,
    before=rings(),zone=h.objects(object=>object.userData.kind==='zone'&&object.userData.player===0&&object.userData.location===4&&object.userData.sequence===2)[0];
  h.scene.canvas.dispatch('click',h.point(zone.getWorldPosition(new THREE.Vector3()).toArray()));h.tick(100);
  assert.equal(h.callbacks.zone.length,1);assert.equal(h.callbacks.zone[0][0].actions[0].id,'monster-2');
  assert.equal(rings(),before);h.scene.dispose();
});

test('unsupported native landing layers emit no substitute mesh while native summon audio and timing remain',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),at={player:0,location:4,sequence:0},card={...base.players[0].zones.monster[0],level:8};
  h.scene.update(base);h.tick(0);h.scene.update({...base,events:[{id:1,type:'summon',kind:'normal',at,card}]});h.tick(0);
  const omitted=NATIVE_SUMMON_LANDING.categories.Advance_s2.filter(layer=>layer.shader==='unsupported'),
    rendered=h.objects(object=>object.userData.kind==='native-summon-layer');
  assert.ok(omitted.length>0);
  for(const layer of omitted)assert.equal(rendered.some(object=>object.userData.particle===layer.name),false);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='land-advance-high').length,1);
  assert.equal(h.scene.pendingPresentationDuration,1000);h.tick(1000);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
});

test('native procedural landings keep their own RGB/alpha blending and render without a texture placeholder',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),at={player:0,location:4,sequence:0},
    card={...base.players[0].zones.monster[0],level:8};
  h.scene.update(base);h.tick(0);h.scene.update({...base,events:[{id:1,type:'summon',kind:'normal',at,card}]});h.tick(80);
  const layer=NATIVE_SUMMON_LANDING.categories.Advance_s2.find(layer=>layer.shader==='native-ring'),
    mesh=h.objects(object=>object.userData.kind==='native-summon-layer'&&object.userData.particle===layer.name)[0];
  assert.ok(mesh.visible);assert.equal(mesh.material.map,null);
  assert.equal(mesh.material.blending,THREE.CustomBlending);
  assert.equal(mesh.material.blendSrc,THREE.SrcAlphaFactor);assert.equal(mesh.material.blendDst,THREE.OneMinusSrcAlphaFactor);
  assert.equal(mesh.material.blendSrcAlpha,THREE.OneFactor);assert.equal(mesh.material.blendDstAlpha,THREE.OneMinusSrcAlphaFactor);
  assert.equal(mesh.material.toneMapped,false);h.scene.dispose();
});

test('native set textures use isolated samplers and stay hidden until loaded, then release with their effect',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true});
  h.scene.update(base);h.tick(0);h.scene.update({...base,events:[{id:1,type:'set',at:{player:0,location:8,sequence:0}}]});h.tick(0);
  const mesh=h.objects(object=>object.userData.kind==='native-summon-layer'&&object.userData.particle==='Particle_afterglow_02')[0],
    request=h.requests.find(request=>request.url.includes('summon-fxt-ple-003'));
  assert.ok(mesh);assert.ok(request);assert.equal(mesh.visible,false);
  const clone=mesh.userData.nativeSummonTextures[0];
  assert.ok(clone);assert.notEqual(clone,request.texture);assert.equal(clone.colorSpace,THREE.SRGBColorSpace);
  assert.equal(clone.wrapS,THREE.RepeatWrapping);assert.equal(clone.wrapT,THREE.RepeatWrapping);
  request.finish();h.tick(80);assert.equal(mesh.visible,true);
  let released=0;clone.addEventListener('dispose',()=>released++);
  h.scene.update(base,{seek:true});h.tick(0);assert.equal(released,1);h.scene.dispose();assert.equal(released,1);
});
