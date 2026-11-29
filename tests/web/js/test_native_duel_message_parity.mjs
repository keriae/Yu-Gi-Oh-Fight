import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import { NATIVE_CARD_ACTIVATION } from '../../../clients/web/assets/mac-duel-effects/card-activation-data.js';
import { createNativeCardActivation } from '../../../clients/web/native-card-activation.js';
import { nativeChainPlaybackDuration, nativeChainResolveSpec } from '../../../clients/web/native-chain-resolve.js';
import { harness,snapshot } from './helpers/duel-scene-harness.mjs';

test('activation uses the shipped invocation particle and card-view sound before a separately chained marker',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true});h.scene.update(base);h.tick(1000);
  const at={player:0,location:4,sequence:0},card=base.players[0].zones.monster[0],event={id:1,type:'chain',number:1,at,card};
  h.scene.update({...base,revision:1,events:[event,{id:2,type:'chain_chained',number:1,at,card}]});h.tick(1);h.tick(100);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='activate').length,1);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='chain').length,0,'native ChainSpot mutes the first link');
  const mesh=h.objects(object=>object.userData.kind==='native-effect-active')[0];
  assert.equal(mesh.userData.particle,'card_invction');assert.ok(mesh.geometry.parameters.width===1&&mesh.geometry.parameters.height===1);
  assert.ok(h.requests.some(request=>request.url===NATIVE_CARD_ACTIVATION.layers[0].texture));
  assert.equal(h.requests.some(request=>request.url.endsWith('/effect-active.png')),false);
  h.tick(1000);assert.equal(h.objects(object=>object.userData.kind==='native-card-activation').length,0);h.scene.dispose();
});

test('the native stationary invocation mesh has authored alpha and one idempotent resource release',()=>{
  const cue=createNativeCardActivation(()=>new THREE.Texture()),mesh=cue.group.getObjectByProperty('isMesh',true),
    layer=NATIVE_CARD_ACTIVATION.layers[0];
  cue.update(500);assert.equal(mesh.rotation.z,0,'the original activation does not spin a web flare');
  const sample=layer.colors[16];assert.ok(Math.abs(mesh.material.opacity-sample[3])<1e-6);
  let released=0;mesh.geometry.addEventListener('dispose',()=>released++);mesh.material.addEventListener('dispose',()=>released++);
  cue.dispose();cue.dispose();assert.equal(released,2);
});

test('a resolving card disabled by the current package negates after the full director and before effect draws',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true});h.scene.update(base);h.tick(1000);
  const at={player:0,location:4,sequence:0},card=base.players[0].zones.monster[0],
    links=[{number:1,at,controller:0,card},{number:2,at,controller:0,card}],next=structuredClone(base);
  next.revision=1;next.players[0].zones.hand=[{code:14558127,location:2,sequence:0,position:1}];next.players[0].zones.deck.length=39;
  next.events=[{id:1,type:'chain_resolving',number:2,chain_count:2,at,card,links,resolving_negation:true,disabled_in_chain:false},
    {id:2,type:'chain_negated',number:2,at,card,native_message:76,repeated:true},
    {id:3,type:'draw',player:0,count:1,cards:[{code:14558127}]}];
  const duration=nativeChainPlaybackDuration(nativeChainResolveSpec(next.events[0]).duration);
  h.scene.update(next);h.tick(0);h.tick(duration-.01);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='SE_EFFECT_INVALID').length,0);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,0);
  h.tick(.02);assert.equal(h.callbacks.sound.filter(([name])=>name==='SE_EFFECT_INVALID').length,1);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,0);
  h.tick(499.98);assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,0);
  h.tick(.02);assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,1);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='SE_EFFECT_INVALID').length,1);h.scene.dispose();
});

test('changed card identity, activation negation and an already disabled instance suppress a second resolve negation',()=>{
  for(const flag of ['card_changed','activation_negated','disabled_in_chain']) {
    const h=harness(),base=snapshot({hand:0,monster:true,animations:true});h.scene.update(base);h.tick(1000);
    const at={player:0,location:4,sequence:0},card=base.players[0].zones.monster[0];
    h.scene.update({...base,revision:1,events:[{id:1,type:'chain_resolving',number:1,chain_count:1,at,card,resolving_negation:true,[flag]:true}]});
    h.tick(1);h.tick(1100);assert.equal(h.callbacks.sound.filter(([name])=>name==='SE_EFFECT_INVALID').length,0,flag);
    assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
  }
});

test('decktop confirmation shares the top anchor, reveals in place, delays the sound to200ms and holds the camera boundary',()=>{
  const captured=[],h=harness({onConfirmCard:(entry)=>captured.push(entry.card.code)}),base=snapshot({hand:0,animations:true});h.scene.update(base);h.tick(1000);
  const cards=[89631139,14558127].map((code,index)=>({index,at:{player:0,location:1,sequence:39-index},card:{code}}));
  h.scene.update({...base,revision:1,events:[{id:1,type:'confirm',native_message:30,player:0,count:2,cards}]});h.tick(1);h.tick(100);
  const records=h.objects(object=>object.userData.kind==='presentation-card').map(object=>object.userData.record);
  assert.equal(records.length,2);assert.equal(captured.length,1);assert.ok(records[0].target.position.equals(records[1].target.position));
  assert.equal(records[1].group.visible,false);assert.equal(h.callbacks.sound.filter(([name])=>name==='confirm').length,0);
  assert.equal(records[0].group.position.z,records[0].target.position.z,'native deck confirmation has no forward appeal');
  h.tick(100);assert.equal(h.callbacks.sound.filter(([name])=>name==='confirm').length,1);
  assert.equal(h.objects(object=>object.userData.kind==='native-deck-confirm-effect').length,1);
  h.tick(800);h.tick(1);assert.equal(captured.length,2);h.tick(200);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='confirm').length,2);
  h.tick(900);assert.ok(h.scene.pendingPresentationDuration>0,'camera still holds after the final card retires');
  h.tick(400);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
});

test('a private decktop confirmation preserves only the native camera wait and seek clears all transient flashes',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true});h.scene.update(base);h.tick(1000);const requests=h.requests.length;
  h.scene.update({...base,revision:1,events:[{id:1,type:'confirm',native_message:30,player:1,count:1,cards:[]}]});h.tick(1);h.tick(1000);
  assert.equal(h.requests.length,requests);assert.ok(h.scene.pendingPresentationDuration>0);h.tick(500);assert.equal(h.scene.pendingPresentationDuration,0);
  const cards=[{at:{player:0,location:1,sequence:39},card:{code:89631139}}];
  h.scene.update({...base,revision:2,events:[{id:2,type:'confirm',native_message:30,player:0,count:1,cards}]});h.tick(1);h.tick(220);
  assert.equal(h.objects(object=>object.userData.kind==='native-deck-confirm-effect').length,1);
  h.scene.update(base,{seek:true});h.tick(1);assert.equal(h.objects(object=>object.userData.kind==='native-deck-confirm-effect').length,0);
  assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);h.scene.dispose();
});
