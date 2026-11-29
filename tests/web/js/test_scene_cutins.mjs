import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';
const settle=async()=>{for(let index=0;index<16;index++)await Promise.resolve();};
function summoned(base,id=base.id){
  const card={...base.players[0].zones.hand[0],player:0,location:4,sequence:0,position:1},next=structuredClone(base);
  next.id=id;next.revision=(base.revision||0)+1;next.players[0].zones.hand=[];next.players[0].zones.monster=[card];
  next.events=[{id:1,type:'move',from:{player:0,location:2,sequence:0},to:{player:0,location:4,sequence:0},from_position:1,to_position:1,reason:0x800,card},
    {id:2,type:'summon',kind:'special',at:{player:0,location:4,sequence:0},position:1,card}];
  return next;
}
test('a late first RAF waits for cutin, then plays the full native summon motion before landing',async()=>{
  let finish;const started=[],h=harness({playCutin:(card,eventId)=>{started.push([card.code,eventId]);return new Promise(resolve=>{finish=resolve;});}}),
    base=snapshot({hand:1,animations:true});h.scene.update(base);h.tick(1000);h.scene.update(summoned(base));h.tick(5000);
  assert.deepEqual(started,[[89631139,1]]);
  let record=h.objects(object=>object.userData.kind==='presentation-card'&&object.userData.record.motion?.summon)[0]?.userData.record;
  assert.ok(record?.motion);const origin=record.group.position.clone();h.tick(1600);assert.equal(record.group.position.distanceTo(origin),0);
  finish(true);await settle();h.tick(150);assert.ok(record.motion,'late wall-clock time must not skip the resumed 600ms native move');
  assert.ok(record.group.position.distanceTo(origin)>0);assert.equal(record.motion.cutinPlayed,true);
  h.tick(451);assert.equal(record.motion.summon.summon,true); // The landing hold still owns this trail.
  for(let index=0;index<20;index++)h.tick(100);
  assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
});

test('context loss and seek cancel a cutin and its late completion cannot release a new room hold',async()=>{
  const pending=[],canceled=[],h=harness({playCutin:()=>new Promise(resolve=>pending.push(resolve)),onSummonCutinCanceled:()=>canceled.push(true),onError(){}}),
    base=snapshot({hand:1,animations:true});h.scene.update(base);h.tick(1000);h.scene.update(summoned(base));h.tick(1);
  assert.equal(pending.length,1);h.scene.canvas.dispatch('webglcontextlost');assert.equal(canceled.length,1);
  h.scene.canvas.dispatch('webglcontextrestored');h.tick(1);
  const nextBase={...snapshot({hand:1,animations:true}),id:'new-room'};h.scene.update(nextBase,{seek:true});h.tick(1000);h.scene.update(summoned(nextBase));h.tick(1);
  assert.equal(pending.length,2);const record=h.objects(object=>object.userData.kind==='presentation-card'&&object.userData.record.motion?.summon)[0].userData.record,
    origin=record.group.position.clone();pending[0](true);await settle();h.tick(2000);assert.equal(record.group.position.distanceTo(origin),0);
  pending[1](false);await settle();h.tick(150);assert.ok(record.group.position.distanceTo(origin)>0);assert.equal(record.motion.cutinPlayed,false);
  h.scene.dispose();
});

test('late RAF after a preceding chain does not rewind or replay its activation when cutin begins',async()=>{
  let finish;const h=harness({playCutin:()=>new Promise(resolve=>{finish=resolve;})}),base=snapshot({hand:1,monster:true,animations:true});
  base.players[0].zones.monster[0].code=97268402;h.scene.update(base);h.tick(1000);
  const next=summoned(base);next.players[0].zones.monster.push({...base.players[0].zones.monster[0],sequence:1});
  next.events=next.events.map(event=>({...event,id:event.id+1}));
  next.events.unshift({id:1,type:'chain',number:1,at:{player:0,location:4,sequence:1},card:next.players[0].zones.monster[1]});
  h.scene.update(next);h.tick(500);
  const activated=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.code===97268402)[0].userData.record;
  assert.ok(activated.activation,'the late frame still samples the activation inside its faster550ms window');
  assert.equal(activated.activation.start,1000,'activation retains the planned message start instead of the late RAF time');
  h.tick(50);
  assert.equal(activated.activation,null,'the activation completes at its faster550ms deadline');
  assert.equal(h.callbacks.sound.filter(([name])=>name==='activate').length,1);
  h.tick(1100);assert.ok(finish,'cutin starts after the preceding native chain deadline');
  assert.equal(activated.activation,null,'the chain completes once rather than rewinding at the cutin gate');
  const target=activated.target.position.clone();h.tick(1600);finish(false);await settle();h.tick(100);
  assert.equal(activated.activation,null);assert.equal(activated.group.position.distanceTo(target),0);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='activate').length,1,'resuming the cutin cannot replay the preceding activation');
  h.scene.dispose();
});
