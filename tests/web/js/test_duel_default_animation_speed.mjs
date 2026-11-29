import test from 'node:test';
import assert from 'node:assert/strict';
import {createDuelPresentationClock,DEFAULT_DUEL_PRESENTATION_SPEED} from '../../../clients/web/duel-presentation-sync.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

function acceleratedScene() {
  let wall=0;
  const clock=createDuelPresentationClock({now:()=>wall,setTimeout:()=>1,clearTimeout(){}});
  clock.setSpeed(DEFAULT_DUEL_PRESENTATION_SPEED);
  const h=harness({presentationClock:clock});
  return {...h,clock,tick(delta=0){wall+=delta;h.tick(delta);},dispose(){h.scene.dispose();clock.dispose();}};
}
const travelling=h=>h.objects(object=>object.userData.kind==='presentation-card');
const hand=h=>h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand')
  .map(object=>object.userData.record);

for(const owner of [0,1])test(`default draw reaches the exact native hand pose at its faster wall-clock boundary for player ${owner}`,()=>{
  const h=acceleratedScene(),base=snapshot({hand:0,animations:true}),duration=owner?250:700;
  base.players[owner].zones.deck=Array.from({length:40},()=>({code:0}));
  try {
    h.scene.update(base);h.tick(1000);
    const next=structuredClone(base);next.revision=1;
    next.players[owner].zones.deck.length=39;
    next.players[owner].zones.hand=[{code:owner?0:14558127,location:2,position:owner?10:5,sequence:0}];
    next.events=[{id:1,type:'draw',player:owner,count:1,cards:[{code:owner?0:14558127}]}];
    h.scene.update(next);h.tick(0);
    assert.equal(h.clock.speed,1.5);assert.equal(travelling(h).length,1);
    h.tick(duration/h.clock.speed-1);
    assert.equal(travelling(h).length,1,'the native arrival and appeal cannot finish early');
    assert.ok(h.scene.pendingPresentationDuration>0);
    h.tick(1.001);
    assert.equal(travelling(h).length,0);assert.equal(h.scene.pendingPresentationDuration,0);
    const [record]=hand(h);assert.equal(record.group.visible,true);
    assert.ok(record.group.position.distanceTo(record.target.position)<1e-7);
    assert.ok(record.group.quaternion.angleTo(record.target.quaternion)<1e-7);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,1);
    if(owner)assert.equal(record.card.code,0,'accelerating cannot disclose the opponent hand');
  } finally {h.dispose();}
});

test('default shuffle keeps the native 140ms identity gate and completes both phases in 200 wall milliseconds',()=>{
  const h=acceleratedScene(),base=snapshot({hand:3,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const records=hand(h),before=records.map(record=>record.material.map),next=structuredClone(base);
    next.revision=1;next.players[0].zones.hand.forEach(card=>card.code=0);
    next.events=[{id:1,type:'shuffle_hand',native_message:33,player:0,count:3}];
    h.scene.update(next);h.tick(0);
    h.tick(140/h.clock.speed-.01);
    assert.deepEqual(records.map(record=>record.material.map),before,'the face gate uses native presentation time once');
    h.tick(.02);assert.ok(records.every((record,index)=>record.material.map!==before[index]));
    h.tick(199-(140/h.clock.speed+.01));
    assert.ok(records.every(record=>record.shuffle));assert.ok(h.scene.pendingPresentationDuration>0);
    h.tick(1.001);
    assert.ok(records.every(record=>record.shuffle===null));assert.equal(h.scene.pendingPresentationDuration,0);
    for(const record of records){assert.ok(record.group.position.distanceTo(record.target.position)<1e-7);assert.ok(record.group.quaternion.angleTo(record.target.quaternion)<1e-7);}
    assert.equal(h.callbacks.sound.filter(([name])=>name==='shuffle_hand').length,1);
  } finally {h.dispose();}
});

test('default hand-to-field play hands off at 267ms without adding another motion or retaining the input wait',()=>{
  const h=acceleratedScene(),base=snapshot({hand:1,animations:true}),at={player:0,location:8,sequence:0};
  try {
    h.scene.update(base);h.tick(1000);
    const next=structuredClone(base);next.revision=1;next.players[0].zones.hand=[];
    next.players[0].zones.spell=[{...base.players[0].zones.hand[0],...at,position:8}];
    next.events=[{id:1,type:'move',from:{player:0,location:2,sequence:0},to:at,
      from_position:1,to_position:8,card:base.players[0].zones.hand[0]},
      {id:2,type:'set',at,card:next.players[0].zones.spell[0]}];
    h.scene.update(next);h.tick(0);h.tick(400/h.clock.speed-1);
    const record=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='spell')[0].userData.record;
    assert.ok(record.motion);assert.ok(h.scene.pendingPresentationDuration>0);
    h.tick(1.001);
    assert.equal(travelling(h).length,0);assert.equal(h.scene.pendingPresentationDuration,0);
    assert.equal(record.motion,null);assert.equal(record.group.visible,true);
    assert.ok(record.group.position.distanceTo(record.target.position)<1e-7);
    assert.ok(record.group.quaternion.angleTo(record.target.quaternion)<1e-7);
  } finally {h.dispose();}
});

test('normal summon travel and landing share the faster clock and unblock together',()=>{
  const h=acceleratedScene(),base=snapshot({hand:1,animations:true}),at={player:0,location:4,sequence:0};
  base.players[0].zones.hand[0].type=1;base.players[0].zones.hand[0].level=4;
  try {
    h.scene.update(base);h.tick(1000);
    const next=structuredClone(base);next.revision=1;next.players[0].zones.hand=[];
    next.players[0].zones.monster=[{...base.players[0].zones.hand[0],...at,position:1}];
    next.events=[{id:1,type:'move',from:{player:0,location:2,sequence:0},to:at,from_position:1,to_position:1,card:next.players[0].zones.monster[0]},
      {id:2,type:'summon',kind:'normal',at,card:next.players[0].zones.monster[0]}];
    h.scene.update(next);h.tick(0);h.tick(600/h.clock.speed);
    assert.equal(travelling(h).length,0);assert.ok(h.scene.pendingPresentationDuration>0,'the landing still waits for its faster rendered duration');
    h.tick(1000/h.clock.speed-1);assert.ok(h.scene.pendingPresentationDuration>0);
    h.tick(1.001);assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(h.scene.pendingPublicEventCount,0);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='land-normal').length,1);
  } finally {h.dispose();}
});

test('changing acceleration halfway through a draw preserves its displayed pose and only rescales the remaining time',()=>{
  const h=acceleratedScene(),base=snapshot({hand:0,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const next=structuredClone(base);next.revision=1;next.players[0].zones.deck.length=39;
    next.players[0].zones.hand=[{code:14558127,location:2,position:5,sequence:0}];
    next.events=[{id:1,type:'draw',player:0,count:1,cards:[{code:14558127}]}];
    h.scene.update(next);h.tick(0);h.tick(100);
    const record=travelling(h)[0].userData.record,position=record.group.position.clone(),rotation=record.group.quaternion.clone();
    h.clock.setSpeed(DEFAULT_DUEL_PRESENTATION_SPEED*2);h.tick(0);
    assert.ok(record.group.position.distanceTo(position)<1e-7);assert.ok(record.group.quaternion.angleTo(rotation)<1e-7);
    h.tick((700-150)/h.clock.speed-1);assert.equal(travelling(h).length,1);
    h.tick(1.001);assert.equal(travelling(h).length,0);assert.equal(h.scene.pendingPresentationDuration,0);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,1);
  } finally {h.dispose();}
});
