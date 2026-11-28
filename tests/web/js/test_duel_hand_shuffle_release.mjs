import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createDuelPresentationClock} from '../../../clients/web/duel-presentation-sync.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const fixture=JSON.parse(fs.readFileSync(new URL('../fixtures/native-melody-summon-scene.json',import.meta.url),'utf8'));
const models=h=>h.objects(object=>['card','presentation-card'].includes(object.userData.kind)).map(object=>object.userData.record);
function assertFinalPose(record,label) {
  assert.ok(record.group.visible,`${label}: the authoritative model is visible`);
  assert.equal(record.presentationHidden,null,`${label}: its travelling model has released it`);
  assert.ok(record.group.position.distanceTo(record.target.position)<1e-7,`${label}: rendered position reaches the authoritative target`);
  assert.ok(record.group.quaternion.angleTo(record.target.quaternion)<1e-6,`${label}: rendered orientation reaches the authoritative target`);
  assert.equal(Boolean(record.handShufflePending),false,`${label}: no completed hand shuffle can override its pose`);
}

function nativeStages() {
  const events=[];
  return fixture.stages.map(({label,state:raw})=>{
    const state=structuredClone(raw);
    events.push(...state.events);state.events=[...events];
    for(const player of state.players)for(const zone of ['deck','extra']) {
      const pile=player.zones[zone];
      if(!Array.isArray(pile))player.zones[zone]=Array.from({length:pile.count},()=>({code:0}));
    }
    return {label,state:{...state,animations_enabled:true,scene_id:'light-court',scene_enabled:true,settings:{master_rule:5}}};
  });
}

for(const {gap,repeat} of [{gap:0,repeat:false},{gap:16,repeat:true},{gap:400,repeat:false}]) {
  test(`native Melody search and Alternative summon release the final field and hand poses (gap ${gap}ms, repeat ${repeat})`,()=>{
    let wall=0;
    const clock=createDuelPresentationClock({now:()=>wall,setTimeout:()=>1,clearTimeout(){}});
    clock.setSpeed(1.5);
    const h=harness({presentationClock:clock}),tick=delta=>{wall+=delta;h.tick(delta);};
    const stages=nativeStages();
    try {
      h.scene.update(stages[0].state);tick(2000);
      for(const {state} of stages.slice(1)) {
        h.scene.update(state);tick(gap);
        if(repeat){h.scene.update(state);tick(0);}
      }
      for(let frame=0;frame<3000&&h.scene.pendingPresentationDuration;frame++)tick(16);
      tick(200);
      assert.equal(h.scene.pendingPresentationDuration,0,'all native presentation events finish');
      const final=models(h);
      assert.equal(final.filter(record=>record.face.userData.kind==='presentation-card').length,0,'no travelling card survives');
      const alternative=final.find(record=>record.card.code===38517737);
      assert.equal(alternative.zone,'monster');assert.equal(alternative.card.sequence,1);
      assertFinalPose(alternative,'Alternative on monster slot 1');
      const sage=final.find(record=>record.card.code===8240199);
      assert.equal(sage.zone,'monster');assert.equal(sage.card.sequence,0);
      assert.ok(sage.group.position.distanceTo(sage.target.position)<1e-7,'the earlier summoned Sage remains on its field target');
      assert.ok(sage.group.quaternion.angleTo(sage.target.quaternion)<1e-6);
      const hand=final.filter(record=>record.zone==='hand').sort((a,b)=>a.card.sequence-b.card.sequence);
      assert.deepEqual(hand.map(record=>record.card.code),[14558127,89631139,48800175],'exactly the final three physical hand cards remain');
      assert.deepEqual(hand.map(record=>record.card.sequence),[0,1,2]);
      for(const record of hand) {
        assert.equal(record.count,3,'the hand uses its final three-card layout');
        assertFinalPose(record,`remaining hand slot ${record.card.sequence}`);
      }
    } finally {h.scene.dispose();clock.dispose();}
  });
}

test('a second native hand shuffle extends the owning ghost before final pose release',()=>{
  const h=harness(),base=snapshot({hand:2,animations:true}),A=89631139,B=55144522;
  const card=(code,sequence)=>({code,player:0,location:2,sequence,position:1});
  base.players[0].zones.hand=[card(A,0),card(B,1)];
  try {
    h.scene.update(base);h.tick(1000);
    const first=structuredClone(base);first.revision=1;first.players[0].zones.hand=[card(B,0),card(A,1)];
    // A preceding native hand confirmation needs message-time models;
    // unlike an isolated shuffle, this history deliberately uses ghosts.
    first.events=[{id:1,type:'confirm',native_message:31,player:0,count:1,
      cards:[{at:{player:0,location:2,sequence:0},card:card(A,0)}]},
      {id:2,type:'shuffle_hand',native_message:33,player:0,count:2,cards:first.players[0].zones.hand}];
    h.scene.update(first);h.tick(0);h.tick(1100);
    const ghost=models(h).find(record=>record.motion?.movementStep?.toCard.sequence===0);
    const second=structuredClone(first);second.revision=2;second.players[0].zones.hand=[card(A,0),card(B,1)];
    second.events.push({id:3,type:'shuffle_hand',native_message:33,player:0,count:2,cards:second.players[0].zones.hand});
    h.scene.update(second);h.tick(200);
    assert.equal(ghost.motion.movementStep.event.id,3,'the first release waits for the newly queued shuffle');
    assert.equal(ghost.finalRecord.presentationHidden,ghost);
    assert.ok(ghost.finalRecord.handShufflePending,'the pending pose is still owned by the unfinished ghost');
    assert.equal(ghost.finalRecord.group.visible,false);
    h.tick(300);h.tick(1);
    assert.equal(h.scene.pendingPresentationDuration,0);
    const final=models(h);
    assert.equal(final.length,2);
    for(const record of final)assertFinalPose(record,`second shuffle slot ${record.card.sequence}`);
  } finally {h.scene.dispose();}
});
