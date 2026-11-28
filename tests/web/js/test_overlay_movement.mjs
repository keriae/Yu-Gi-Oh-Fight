import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../../../clients/web/lib/three/three.module.min.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const materialCode=74677422;
const detached=(id,player,index,to,reason=0x40)=>({id,type:'move',
  from:{player,location:4,sequence:0},to:{player,...to},from_overlay:true,to_overlay:false,
  from_position:index,to_position:1,reason,card:{code:materialCode}});
function setup(player=0) {
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true});
  if(player===1){base.players[1].zones.monster=base.players[0].zones.monster;base.players[0].zones.monster=[];}
  h.scene.update(base);h.tick(1000);
  const host=h.objects(object=>object.userData.kind==='card')[0].userData.record;
  const next={...base,revision:1,players:base.players.map(value=>({...value,zones:{...value.zones}})),events:[]};
  return {h,base,host,next};
}

test('ordinary detach uses the native material offset and face-up rotation on either side',()=>{
  for(const player of [0,1]) {
    const {h,host,next}=setup(player),origin=host.group.position.clone(),rotation=host.group.quaternion.clone();
    next.events=[detached(1,player,4,{location:16,sequence:0})];
    next.players[player].zones.grave=[{code:materialCode,location:16,sequence:0,position:1}];
    h.scene.update(next);h.tick(0);
    const ghost=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
    assert.ok(ghost.motion.from.distanceTo(origin.clone().add(new THREE.Vector3(1,-.12,0)))<1e-9);
    assert.ok(ghost.motion.rotation.angleTo(rotation)<1e-9,'material index 4 does not turn it to defense');
    assert.equal(ghost.motion.movementStep.fromCard.position,1);
    assert.equal(ghost.motion.movementStep.fromCard.material_index,4);
    assert.equal(ghost.motion.movementStep.toCard.material_index,undefined);
    assert.equal(host.motion,null);
    assert.equal(h.scene.pendingPresentationDuration,900);
    h.tick(900);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
  }
});

test('rule cleanup and material returns to Extra retain the native model-free path',()=>{
  for(const [location,reason] of [[16,0x400],[64,0x40]]) {
    const {h,host,next}=setup();next.events=[detached(1,0,0,{location,sequence:0},reason)];
    next.players[0].zones[location===16?'grave':'extra']=[{code:materialCode,location,sequence:0,position:1}];
    h.scene.update(next);h.tick(1);
    assert.equal(host.motion,null);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
    assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
  }
});

test('two detached materials keep independent ghosts while the host moves later in the same packet',()=>{
  const {h,host,next}=setup(),to={player:0,location:16,sequence:2};
  next.events=[detached(1,0,0,{location:16,sequence:0}),detached(2,0,0,{location:16,sequence:1}),
    {id:3,type:'move',from:{player:0,location:4,sequence:0},to,from_position:1,to_position:1,card:{...host.card,...to}}];
  next.players[0].zones.monster=[];
  next.players[0].zones.grave=[0,1].map(sequence=>({code:materialCode,location:16,sequence,position:1})).concat({...host.card,...to});
  h.scene.update(next);h.tick(0);
  const ghosts=h.objects(object=>object.userData.kind==='presentation-card').map(object=>object.userData.record);
  assert.equal(ghosts.length,3);assert.equal(new Set(ghosts).size,3);
  assert.deepEqual(ghosts.map(record=>record.motion.movementStep.event.id).sort(),[1,2,3]);
  assert.equal(ghosts.filter(record=>record.motion.movementStep.event.from_overlay).length,2);
  h.tick(3000);assert.equal(h.scene.pendingPresentationDuration,0);
  assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);h.scene.dispose();
});

test('a preceding host activation still uses the host when a material detaches later in the packet',()=>{
  const {h,host,next}=setup(),at={player:0,location:4,sequence:0};
  next.events=[{id:1,type:'chain',number:1,at,card:host.card},detached(2,0,0,{location:16,sequence:0})];
  next.players[0].zones.grave=[{code:materialCode,location:16,sequence:0,position:1}];
  h.scene.update(next);h.tick(1);
  assert.ok(host.activation,'a material ghost cannot alias its host during activation');
  const material=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
  assert.equal(material.activation,undefined);assert.equal(material.card.code,materialCode);
  h.tick(3000);h.scene.dispose();
});

test('attaching a field card preserves its known face and native material offset for every index',()=>{
  for(const player of [0,1])for(const index of [0,2,4]) {
    const {h,base,host,next}=setup(player),source={...host.card,code:materialCode,sequence:1};
    base.players[player].zones.monster=[host.card,source];h.scene.update(base);h.tick(1000);
    const record=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.sequence===1)[0].userData.record;
    next.players[player].zones.monster=[{...host.card,materials:Array(index+1).fill(materialCode)}];
    next.events=[{id:1,type:'move',from:{player,location:4,sequence:1},to:{player,location:4,sequence:0},
      from_position:1,to_position:index,from_overlay:false,to_overlay:true,reason:0x200008,card:source}];
    h.scene.update(next);h.tick(1);
    assert.equal(record.face.userData.kind,'presentation-card');assert.equal(record.card.code,materialCode);
    assert.equal(record.card.position,1,'the overlay index is never a face-down or defense position');
    assert.equal(record.card.location,0x84);assert.equal(record.card.material_index,index);
    assert.ok(record.target.position.distanceTo(host.target.position.clone().add(new THREE.Vector3((index+1)*.2,-(index+2)*.02,0)))<1e-9);
    assert.ok(record.target.quaternion.angleTo(host.target.quaternion)<1e-9);
    assert.equal(host.motion,null);assert.equal(h.scene.pendingPresentationDuration,399);
    h.tick(399);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);h.scene.dispose();
  }
});
