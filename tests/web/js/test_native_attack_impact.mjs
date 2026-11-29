import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import { NATIVE_ATTACK_IMPACT } from '../../../clients/web/assets/mac-duel-effects/attack-impact-data.js';
import { nativeAttackAttributeSpec, nativeAttackImpactSpec, createNativeAttackImpact } from '../../../clients/web/native-attack-impact.js';
import { harness, snapshot } from './helpers/duel-scene-harness.mjs';

const attributes=[[32,'dark'],[1,'earth'],[4,'fire'],[16,'light'],[2,'water'],[8,'wind'],[64,'divine']];
test('damage calculation selects native attribute S1/S2, attack/defence guards and viewer-relative direct hit sounds',()=>{
  for(const [attribute,name] of attributes)for(const atk of [1999,2000]) {
    const event={to:{player:1,location:4,sequence:0},attacker:{atk},defender:{atk:0,def:0,position:1}},
      spec=nativeAttackImpactSpec(event,{attribute,atk:100});
    assert.equal(spec.category,`${name}-s${atk>=2000?2:1}`);
    assert.equal(spec.tailSound,`attack-a-${name}-${atk>=2000?'special':'default'}-01`);
    assert.equal(spec.hitSound,`attack-a-${name}-${atk>=2000?'special':'default'}-02`);
    assert.equal(spec.impactAt,atk>=2000?650:400);
  }
  assert.deepEqual(nativeAttackAttributeSpec({attribute:32|16}),['dark',0xc84bfa]);
  const event={to:{},attacker:{atk:1700},defender:{position:4,atk:0,def:1800}};
  assert.equal(nativeAttackImpactSpec(event,{attribute:4}).category,'guard');
  assert.equal(nativeAttackImpactSpec(event,{attribute:4}).hitSound,'attack-guard');
  assert.equal(nativeAttackImpactSpec({...event,defender:{position:1,atk:1700}}).category,'guard');
  assert.equal(nativeAttackImpactSpec({...event,to:null},{attribute:4},{},0).category,'far');
  assert.equal(nativeAttackImpactSpec({...event,to:null},{attribute:4},{},1).category,'near');
  assert.equal(nativeAttackImpactSpec({...event,to:null},{attribute:4},{},1).hitSound,'direct-attack-player');
});

test('all native hit assets and attack AudioClips retain verified publisher provenance',()=>{
  const root=new URL('../../../clients/web/assets/',import.meta.url),
    manifest=JSON.parse(fs.readFileSync(new URL('mac-duel-effects/attack-impact-manifest.json',root),'utf8')),
    audio=JSON.parse(fs.readFileSync(new URL('mac-duel-audio.manifest.json',root),'utf8'));
  assert.equal(manifest.categories.length,17);assert.equal(Object.keys(NATIVE_ATTACK_IMPACT.categories).length,17);
  for(const item of manifest.items)assert.equal(crypto.createHash('sha256').update(fs.readFileSync(new URL('mac-duel-effects/'+item.path,root))).digest('hex'),item.sha256);
  for(const [attribute,name] of attributes)for(const atk of [1000,2000]) {
    const spec=nativeAttackImpactSpec({to:{},attacker:{atk}},{attribute});
    for(const alias of [spec.tailSound,spec.hitSound]) {
      const record=audio.items.find(item=>item.event===alias);assert.ok(record,alias);
      assert.equal(record.object_name,'SE_'+alias.replaceAll('-','_').toUpperCase());
      assert.equal(crypto.createHash('sha256').update(fs.readFileSync(new URL(record.path.replace(/^assets\//,''),root))).digest('hex'),record.sha256);
    }
  }
  for(const layer of Object.values(NATIVE_ATTACK_IMPACT.categories).flat()) {
    assert.equal(layer.scales.length,33);assert.equal(layer.colors.length,33);
    assert.ok([...layer.scales.flat(),...layer.colors.flat(),...layer.angular_velocity.flat()].every(Number.isFinite));
  }
});

test('native hit groups animate multiple original meshes and dispose unique geometry/material resources once',()=>{
  for(const [attribute] of attributes) {
    const spec=nativeAttackImpactSpec({to:{}},{attribute,atk:2500}),effect=createNativeAttackImpact(spec,()=>new THREE.Texture()),meshes=[];
    effect.group.traverse(object=>{if(object.isMesh)meshes.push(object);});
    assert.equal(meshes.length,spec.layers.length);assert.ok(meshes.length>1);
    effect.update(100,new THREE.PerspectiveCamera());assert.ok(meshes.some(mesh=>mesh.visible));
    assert.ok(meshes.every((mesh,index)=>mesh.geometry.attributes.position.count>0&&
      mesh.material.depthWrite===(spec.layers[index].material_state.zwrite===1)));
    const resources=new Set(meshes.flatMap(mesh=>[mesh.geometry,mesh.material]));let released=0;
    for(const resource of resources)resource.addEventListener('dispose',()=>released++);
    effect.dispose();effect.dispose();assert.equal(released,resources.size);
  }
});

test('light S2 preserves the native alpha-blended background and radial material profile',()=>{
  const spec=nativeAttackImpactSpec({to:{}},{attribute:16,atk:3000}),
    effect=createNativeAttackImpact(spec,()=>new THREE.Texture()),meshes=[];
  effect.group.traverse(object=>{if(object.isMesh)meshes.push(object);});
  const index=spec.layers.findIndex(layer=>layer.name==='BG'),layer=spec.layers[index],mesh=meshes[index];
  assert.equal(layer.material,'fxm_hitlit_BG_001');
  assert.equal(layer.material_state.src_blend,5);assert.equal(layer.material_state.dst_blend,10);
  assert.equal(mesh.material.blending,THREE.CustomBlending);
  assert.equal(mesh.material.blendSrc,THREE.SrcAlphaFactor);assert.equal(mesh.material.blendDst,THREE.OneMinusSrcAlphaFactor);
  assert.equal(layer.ring_profile.floats._Alpha,.56);
  effect.update(100,new THREE.PerspectiveCamera());assert.ok(mesh.visible);assert.ok(mesh.material.opacity>0);
  const shader={uniforms:{},vertexShader:'#include <uv_vertex>',fragmentShader:'#include <map_fragment>'};
  mesh.material.onBeforeCompile(shader);assert.ok(shader.fragmentShader.includes('nativeRingProfile'));
  assert.deepEqual(shader.uniforms._Emission.value,[0,0,0,1]);effect.dispose();
});

test('cold hit textures cannot expire the native flash before its first visible frame',()=>{
  const spec=nativeAttackImpactSpec({to:{}},{attribute:4,atk:3000}),textures=[];
  const effect=createNativeAttackImpact(spec,()=>{const texture=new THREE.Texture();texture.userData.assetReady=false;textures.push(texture);return texture;}),
    ready=createNativeAttackImpact(spec,()=>new THREE.Texture()),meshes=[],readyMeshes=[];
  effect.group.traverse(object=>{if(object.isMesh)meshes.push(object);});
  ready.group.traverse(object=>{if(object.isMesh)readyMeshes.push(object);});
  assert.equal(effect.update(1200,new THREE.PerspectiveCamera()),false);
  for(const texture of textures)texture.userData.assetReady=true;
  effect.update(1300,new THREE.PerspectiveCamera());ready.update(0,new THREE.PerspectiveCamera());
  assert.deepEqual(meshes.map(mesh=>mesh.scale.toArray()),readyMeshes.map(mesh=>mesh.scale.toArray()));
  effect.update(1400,new THREE.PerspectiveCamera());ready.update(100,new THREE.PerspectiveCamera());
  assert.deepEqual(meshes.map(mesh=>mesh.visible),readyMeshes.map(mesh=>mesh.visible));
  assert.ok(meshes.some(mesh=>mesh.visible));effect.dispose();ready.dispose();
});

test('ATTACK shows its declaration only; BATTLE hits at400ms before Damage and lingering native layers never block input',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),
    from={player:0,location:4,sequence:0},to={player:1,location:4,sequence:0};
  base.players[0].zones.monster[0].attribute=4;base.players[1].zones.monster=[{...base.players[0].zones.monster[0],atk:1000,position:1}];
  h.scene.update(base);h.tick(1000);
  const declare={id:1,type:'attack',native_message:110,from,to};
  h.scene.update({...base,revision:1,events:[declare]});h.tick(1);h.tick(199);
  assert.ok(h.requests.some(request=>request.url.includes('/hit-')),'declaration warms the eventual hit textures before damage calculation');
  assert.ok(h.objects(object=>object.userData.kind==='attack-declaration-line').length);
  assert.equal(h.callbacks.sound.length,0,'declaration cannot play the attack or hit sound');
  const battle={id:2,type:'battle',native_message:111,from,to,attacker:{atk:1700,def:1000},defender:{atk:1000,def:0,position:1},damage_next:true},
    damage={id:3,type:'damage',player:1,amount:700,resulting_lp:7300};
  h.scene.update({...base,revision:2,events:[declare,battle,damage]});h.tick(1);
  assert.equal(h.objects(object=>object.userData.kind==='attack-declaration-line').length,0);
  assert.deepEqual(h.callbacks.sound.map(([name])=>name),['attack-a-fire-default-01']);
  h.tick(399);assert.equal(h.objects(object=>object.userData.kind==='native-attack-impact').length,0);
  h.tick(1);
  assert.deepEqual(h.callbacks.sound.map(([name])=>name),['attack-a-fire-default-01','attack-a-fire-default-02','cost']);
  const impact=h.objects(object=>object.userData.kind==='native-attack-impact')[0];
  assert.equal(impact.userData.category,'fire-s1');assert.ok(h.objects(object=>object.userData.kind==='native-attack-impact-layer').length>1);
  const camera=h.scene.camera.position.clone();h.tick(100);assert.ok(h.scene.camera.position.equals(camera));
  h.tick(2500);assert.equal(h.scene.pendingPresentationDuration,0,'five-second cleanup does not extend the engine wait');
  assert.equal(h.objects(object=>object.userData.kind==='native-attack-impact').length,1,'the native hit resource is still within its five-second lifetime');
  h.scene.update({...base,revision:3,events:[declare,battle,damage],prompt:{id:'next-selection',kind:15,min:1,max:1,
    actions:[{id:'next-material',kind:'select',card:{...base.players[0].zones.monster[0],player:0}}]}});
  h.tick(0);const record=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='monster')[0].userData.record;
  h.scene.canvas.dispatch('click',h.point(record.group.position.toArray()));
  assert.equal(h.callbacks.card.length,1,'lingering hit meshes cannot consume the next field-card selection');
  h.scene.update(base,{seek:true});h.tick(1);assert.equal(h.objects(object=>object.userData.kind==='native-attack-impact').length,0);
  h.scene.dispose();
});

test('disabled declarations clear their target without allocating a battle hit or attack sound',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),from={player:0,location:4,sequence:0};
  h.scene.update(base);h.tick(1000);
  h.scene.update({...base,revision:1,events:[{id:1,type:'attack',native_message:110,from,to:null},{id:2,type:'attack_disabled'}]});h.tick(1);
  assert.deepEqual(h.callbacks.sound.map(([name])=>name),['da-text']);h.tick(200);
  assert.equal(h.objects(object=>object.userData.kind==='attack-declaration-line').length,0);
  assert.equal(h.objects(object=>object.userData.kind==='native-direct-impact').length,0);h.scene.dispose();
});

test('destroying a defence-position monster hits its captured field anchor without an LP Damage message',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),
    from={player:0,location:4,sequence:0},to={player:1,location:4,sequence:0},
    attacker={...base.players[0].zones.monster[0],attribute:16},defender={...attacker,code:2,position:4};
  base.players[0].zones.monster=[attacker];base.players[1].zones.monster=[defender];
  h.scene.update(base);h.tick(1000);
  const anchor=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.player===1)[0].userData.record.target.position.clone(),
    battle={id:1,type:'battle',native_message:111,from,to,damage_next:false,
      attacker:{atk:3000,def:2500,destroyed:false},defender:{atk:3000,def:2500,position:4,destroyed:true}},
    grave={...defender,location:16},move={id:2,type:'move',from:to,to:{...to,location:16},reason:33,
      from_position:4,to_position:1,card:grave};
  h.scene.update({...base,revision:1,events:[battle,move],players:[base.players[0],
    {...base.players[1],zones:{...base.players[1].zones,monster:[],grave:[grave]}}]});
  h.tick(1);h.tick(650);
  const impact=h.objects(object=>object.userData.kind==='native-attack-impact')[0];
  assert.ok(impact.visible);assert.equal(impact.userData.category,'light-s2');
  assert.ok(impact.position.equals(anchor.add(new THREE.Vector3(0,5,0))));
  assert.deepEqual(h.callbacks.sound.map(([name])=>name),['attack-a-light-special-01','attack-a-light-special-02']);
  h.tick(600);assert.ok(impact.parent,'the destruction movement does not remove the hit prefab');h.scene.dispose();
});

test('a hit loaded after five seconds still renders for its full lifetime without blocking field selection',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),
    from={player:0,location:4,sequence:0},to={player:1,location:4,sequence:0};
  base.players[0].zones.monster[0].attribute=4;
  base.players[1].zones.monster=[{...base.players[0].zones.monster[0],atk:1000,position:1}];
  h.scene.update(base);h.tick(1000);
  const battle={id:1,type:'battle',native_message:111,from,to,attacker:{atk:3000,def:2500},
    defender:{atk:1000,def:0,position:1},damage_next:false};
  h.scene.update({...base,revision:1,events:[battle]});h.tick(1);h.tick(650);h.tick(6000);
  const impact=h.objects(object=>object.userData.kind==='native-attack-impact')[0];
  assert.ok(impact,'loading must not retire the hit before its textures arrive');
  assert.equal(impact.visible,false);assert.equal(h.scene.pendingPresentationDuration,0);
  h.scene.update({...base,revision:2,events:[battle],prompt:{id:'late-hit-target',kind:15,min:1,max:1,
    actions:[{id:'target',kind:'select',card:{...base.players[0].zones.monster[0],player:0}}]}});
  h.tick(0);
  const record=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='monster'&&object.userData.record.card.player===0)[0].userData.record;
  h.scene.canvas.dispatch('click',h.point(record.group.position.toArray()));
  assert.equal(h.callbacks.card.length,1,'a pending late hit cannot consume the next target-selection click');
  for(const request of h.requests.filter(request=>request.url.includes('/hit-')))request.finish();
  h.tick(0);h.tick(100);assert.ok(impact.visible,'late textures start the authored flash from birth');
  h.tick(4899);assert.ok(impact.parent,'the native hit remains alive for five seconds after readiness');
  assert.equal(h.scene.pendingPresentationDuration,0);
  h.tick(1);assert.equal(impact.parent,null,'the late hit releases its resources at its own five-second deadline');
  h.scene.dispose();
});
