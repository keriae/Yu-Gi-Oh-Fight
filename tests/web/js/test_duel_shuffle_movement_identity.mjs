import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';
import {nativeMovementEvents} from '../../../clients/web/duel-movement.js';

const A=89631139,B=55144522;
const models=h=>h.objects(object=>['card','presentation-card'].includes(object.userData.kind)).map(object=>object.userData.record);
const visible=h=>models(h).filter(record=>record.group.visible);
const handCard=(code,player,sequence,known)=>({code:known?code:0,player,location:2,sequence,position:known?1:10});
const handConfirmation=(player=0)=>({id:1,type:'confirm',native_message:31,player,count:1,
  cards:[{at:{player,location:2,sequence:0},card:handCard(A,player,0,true)}]});

for(const owner of [0,1])for(const viewer of [0,1]) {
  test(`draw, reordered shuffle and field move keep native physical slots for owner ${owner}, viewer ${viewer}`,()=>{
    const known=owner===viewer,h=harness({playerId:viewer===0?'A':'B'}),base=snapshot({hand:0,viewer,animations:true});
    base.players[owner].zones.hand=[handCard(A,owner,0,known)];
    base.players[owner].zones.deck=Array.from({length:40},()=>({code:0}));
    try {
      h.scene.update(base);h.tick(1000);
      const next=structuredClone(base),at={player:owner,location:8,sequence:0};
      next.revision=1;next.players[owner].zones.deck.length=39;
      next.players[owner].zones.spell=[{code:B,...at,position:1}];
      next.events=[{id:1,type:'draw',player:owner,count:1,cards:[{code:known?B:0}]},
        {id:2,type:'shuffle_hand',native_message:33,player:owner,count:2,
          cards:[handCard(B,owner,0,known),handCard(A,owner,1,known)]},
        {id:3,type:'move',from:{player:owner,location:2,sequence:0},to:at,from_position:1,to_position:1,card:{code:B}}];
      h.scene.update(next);h.tick(0);
      assert.equal(visible(h).filter(record=>record.zone==='spell').length,0,'the future field card waits behind draw and shuffle');
      assert.equal(visible(h).length,2,'exactly the original hand and drawn card are visible');
      const drawn=models(h).find(record=>record.motion?.movementStep?.event.type==='draw');
      const oldSlot=models(h).find(record=>record.motion?.movementStep?.event.shuffle_hand_step);
      assert.ok(drawn&&oldSlot);
      const drawDuration=known?700:250;
      h.tick(drawDuration);
      assert.equal(drawn.shuffle.start,1000+drawDuration);assert.equal(oldSlot.shuffle.start,1000+drawDuration);
      assert.equal(visible(h).filter(record=>record.zone==='hand').length,2);
      const previous=[oldSlot.material.map,drawn.material.map];
      h.tick(139);assert.deepEqual([oldSlot.material.map,drawn.material.map],previous,'source identities remain until140ms');
      h.tick(1);
      if(known) {
        assert.notEqual(oldSlot.material.map,previous[0]);assert.notEqual(drawn.material.map,previous[1]);
        assert.equal(oldSlot.shuffle.textureCard.code,B);assert.equal(drawn.shuffle.textureCard.code,A);
      } else {
        assert.deepEqual([oldSlot.material.map,drawn.material.map],previous,'private hands keep their sleeves during refresh');
      }
      h.tick(160);
      assert.equal(oldSlot.motion.movementStep.event.id,3,'post-shuffle slot0 owns the field move');
      assert.equal(oldSlot.motion.movementStep.fromCard.code,known?B:0);
      assert.equal(drawn.finalRecord.card.code,known?A:0,'old slot1 now holds the replacement identity');
      h.tick(700);h.tick(1);
      assert.equal(models(h).filter(record=>record.face.userData.kind==='presentation-card').length,0);
      assert.equal(visible(h).length,2);assert.equal(visible(h).filter(record=>record.zone==='spell').length,1);
      assert.equal(h.scene.pendingPresentationDuration,0);
      for(const record of visible(h)) {
        assert.equal(Boolean(record.handShufflePending),false,'completed shuffle state cannot override the final hand or field pose');
        assert.ok(record.group.position.distanceTo(record.target.position)<1e-7,'the visible physical card reaches its final slot');
        assert.ok(record.group.quaternion.angleTo(record.target.quaternion)<1e-6,'the visible physical card reaches its final orientation');
      }
    } finally {h.scene.dispose();}
  });
}

for(const owner of [0,1])for(const duplicate of [false,true]) {
  test(`two shuffles refresh physical slots before a later move for owner ${owner}, duplicate ${duplicate}`,()=>{
    const code=duplicate?A:B,h=harness({playerId:owner===0?'A':'B'}),base=snapshot({hand:0,viewer:owner,animations:true});
    base.players[owner].zones.hand=[handCard(A,owner,0,true),handCard(code,owner,1,true)];
    try {
      h.scene.update(base);h.tick(1000);
      const next=structuredClone(base),at={player:owner,location:8,sequence:0};next.revision=1;
      next.players[owner].zones.hand=[handCard(A,owner,0,true)];next.players[owner].zones.spell=[{code,...at,position:1}];
      next.events=[{id:1,type:'shuffle_hand',player:owner,count:2,cards:[handCard(code,owner,0,true),handCard(A,owner,1,true)]},
        {id:2,type:'shuffle_hand',player:owner,count:2,cards:[handCard(A,owner,0,true),handCard(code,owner,1,true)]},
        {id:3,type:'move',from:{player:owner,location:2,sequence:1},to:at,from_position:1,to_position:1,card:{code}}];
      h.scene.update(next);h.tick(0);
      const slots=models(h).filter(record=>record.motion?.movementStep?.event.shuffle_hand_step).sort((a,b)=>a.card.sequence-b.card.sequence);
      assert.equal(slots.length,2);assert.equal(visible(h).filter(record=>record.zone==='spell').length,0);
      h.tick(140);assert.deepEqual(slots.map(record=>record.shuffle.textureCard.code),[code,A]);
      h.tick(160);assert.deepEqual(slots.map(record=>record.motion.movementStep.event.id),[2,2]);
      h.tick(140);assert.deepEqual(slots.map(record=>record.shuffle.textureCard.code),[A,code]);
      h.tick(160);assert.equal(slots[1].motion.movementStep.event.id,3);assert.equal(slots[1].motion.movementStep.fromCard.code,code);
      h.tick(200);assert.equal(visible(h).filter(record=>record.zone==='hand').length,1);
      h.tick(200);h.tick(1);assert.equal(visible(h).length,2);assert.equal(h.scene.pendingPresentationDuration,0);
      assert.equal(models(h).filter(record=>record.face.userData.kind==='presentation-card').length,0);
      assert.equal(h.callbacks.sound.filter(([name])=>name==='shuffle_hand').length,2);
    } finally {h.scene.dispose();}
  });
}

test('an observer near hand cannot borrow a later public identity for its earlier private draw or shuffle',()=>{
  const h=harness({playerId:'observer'}),base=snapshot({hand:0,animations:true});base.spectator=true;
  try {
    h.scene.update(base);h.tick(1000);
    const next=structuredClone(base);next.revision=1;next.players[0].zones.deck.length=39;
    next.players[0].zones.hand=[{...handCard(A,0,0,true),position:5}];
    next.events=[{id:1,type:'draw',player:0,count:1,cards:[{code:0}]},
      {id:2,type:'shuffle_hand',player:0,count:1,cards:[handCard(0,0,0,false)]},
      {id:3,type:'shuffle_hand',player:0,count:1,cards:[{...handCard(A,0,0,true),position:5}]}];
    h.scene.update(next);h.tick(0);
    const drawn=models(h).find(record=>record.motion?.movementStep?.event.type==='draw');
    assert.equal(drawn.motion.movementStep.toCard.code,0);assert.equal(drawn.movementSteps[0].fromCard.code,0);assert.equal(drawn.movementSteps[0].toCard.code,0);
    h.tick(700);h.tick(140);assert.equal(drawn.card.code,0);assert.equal(drawn.shuffle.textureCard.code,0);
    h.tick(160);h.tick(139);assert.equal(drawn.card.code,0);
    h.tick(1);assert.equal(drawn.card.code,A);assert.equal(drawn.shuffle.textureCard.position,5);
    h.tick(160);h.tick(1);assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

test('a later authorized replay confirmation cannot rewrite an explicit unknown shuffle descriptor',()=>{
  const base=snapshot({hand:0,animations:true}),at={player:0,location:2,sequence:0};
  base.players[0].zones.hand=[handCard(0,0,0,false)];
  const events=[{id:1,type:'shuffle_hand',player:0,count:1,cards:[handCard(0,0,0,false)]},
    {id:2,type:'confirm',native_message:31,player:0,count:1,cards:[{index:0,at,card:{code:A,...at,position:10}}]}];
  assert.equal(nativeMovementEvents(events,base,{handShuffles:true})[0].card.code,0);
  const revealed=[],h=harness({playerId:'observer',condition:'Replay',onConfirmCard:entry=>revealed.push(entry)});
  try {
    h.scene.update(base);h.tick(1000);h.scene.update({...base,events});h.tick(0);
    const ghost=models(h).find(record=>record.motion?.movementStep?.event.shuffle_hand_step);
    h.tick(140);assert.equal(ghost.card.code,0);assert.equal(ghost.shuffle.textureCard.code,0);assert.equal(revealed.length,0);
    h.tick(160);assert.equal(revealed.length,1);assert.equal(ghost.confirmation.texture,h.requests.find(request=>request.url===`/card-image/${A}?width=352`).texture);
    h.tick(1000);h.tick(1);assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

test('legacy unknown draw descriptors do not borrow a final public hand from an observer near seat',()=>{
  const h=harness({playerId:'observer'}),base=snapshot({hand:0,animations:true});base.spectator=true;
  try {
    h.scene.update(base);h.tick(1000);
    const next=structuredClone(base);next.revision=1;next.players[0].zones.deck.length=39;
    next.players[0].zones.hand=[{...handCard(A,0,0,true),position:5}];
    next.events=[{id:1,type:'draw',player:0,count:1}];h.scene.update(next);h.tick(0);
    const drawn=models(h).find(record=>record.motion?.movementStep?.event.type==='draw');
    assert.equal(drawn.motion.movementStep.toCard.code,0);
    h.tick(700);h.tick(1);assert.equal(visible(h).length,1);assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

test('an opposing public hand stays public during the remaining-hand layout after a private card leaves',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),publicCard={...handCard(A,1,1,true),position:5};
  base.players[1].zones.hand=[handCard(0,1,0,false),publicCard];
  try {
    h.scene.update(base);h.tick(1000);
    const next=structuredClone(base),at={player:1,location:8,sequence:0};next.revision=1;
    next.players[1].zones.hand=[{...publicCard,sequence:0}];next.players[1].zones.spell=[{code:B,...at,position:1}];
    next.events=[{id:1,type:'shuffle_hand',player:1,count:2,cards:[handCard(0,1,0,false),publicCard]},
      {id:2,type:'move',from:{player:1,location:2,sequence:0},to:at,from_position:1,to_position:1,card:{code:B}}];
    h.scene.update(next);h.tick(300);
    const remaining=models(h).find(record=>record.motion?.movementStep?.event.hand_layout_step);
    assert.equal(remaining.motion.movementStep.fromCard.code,A);assert.equal(remaining.motion.movementStep.fromCard.position,5);
    h.tick(25);assert.equal(remaining.card.code,A);assert.equal(remaining.material.map,h.requests.find(request=>request.url===`/card-image/${A}?width=352`).texture);
    h.tick(375);h.tick(1);assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(visible(h).length,2);
  } finally {h.scene.dispose();}
});

test('changing the scene during a slot refresh preserves its identity gate and completes the current models',()=>{
  const h=harness(),base=snapshot({hand:2,animations:true});base.players[0].zones.hand[1].code=B;
  try {
    h.scene.update(base);h.tick(1000);
    const next=structuredClone(base);next.revision=1;next.scene_id='light-court';next.scene_enabled=true;
    next.players[0].zones.hand=[handCard(B,0,0,true),handCard(A,0,1,true)];
    next.events=[handConfirmation(),{id:2,type:'shuffle_hand',player:0,count:2,cards:next.players[0].zones.hand}];
    h.scene.update(next);h.tick(0);h.tick(1075);
    const ghosts=models(h).filter(record=>record.face.userData.kind==='presentation-card'),maps=ghosts.map(record=>record.material.map);
    assert.equal(ghosts.length,2,'the preceding confirmation retains message-time models');
    h.scene.update({...next,scene_id:'star-court'});h.tick(64);
    assert.deepEqual(ghosts.map(record=>record.material.map),maps);assert.equal(visible(h).length,2);
    h.tick(1);assert.ok(ghosts.every(record=>record.shuffle.identityRefreshed));
    h.tick(160);h.tick(100);h.tick(1);
    assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(visible(h).length,2);
    assert.equal(models(h).filter(record=>record.face.userData.kind==='presentation-card').length,0);
  } finally {h.scene.dispose();}
});

test('a new snapshot extends an unfinished shuffle using its refreshed slot identity',()=>{
  const h=harness(),base=snapshot({hand:2,animations:true});base.players[0].zones.hand[1].code=B;
  try {
    h.scene.update(base);h.tick(1000);
    const first=structuredClone(base);first.revision=1;first.players[0].zones.hand=[handCard(B,0,0,true),handCard(A,0,1,true)];
    first.events=[handConfirmation(),{id:2,type:'shuffle_hand',player:0,count:2,cards:first.players[0].zones.hand}];
    h.scene.update(first);h.tick(0);h.tick(1100);
    const departure=models(h).find(record=>record.motion?.movementStep?.toCard.sequence===0);
    const second=structuredClone(first),at={player:0,location:8,sequence:0};second.revision=2;
    second.players[0].zones.hand=[handCard(A,0,0,true)];second.players[0].zones.spell=[{code:B,...at,position:1}];
    second.events.push({id:3,type:'move',from:{player:0,location:2,sequence:0},to:at,from_position:1,to_position:1,card:{code:B}});
    h.scene.update(second);h.tick(40);assert.equal(departure.shuffle.textureCard.code,B);
    h.tick(160);assert.equal(departure.motion.movementStep.event.id,3);assert.equal(departure.motion.movementStep.fromCard.code,B);
    assert.equal(visible(h).filter(record=>record.zone==='spell').length,0);
    h.tick(400);h.tick(1);assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(visible(h).length,2);
  } finally {h.scene.dispose();}
});

for(const change of ['disable','seek','view']) {
  test(`${change} clears in-flight shuffle slot models and restores the authoritative field`,()=>{
    const h=harness({playerId:'observer'}),base=snapshot({hand:2,animations:true});base.players[0].zones.hand[1].code=B;
    try {
      h.scene.update(base);h.tick(1000);
      const next=structuredClone(base);next.revision=1;next.players[0].zones.hand=[handCard(B,0,0,true),handCard(A,0,1,true)];
      next.events=[handConfirmation(),{id:2,type:'shuffle_hand',player:0,count:2,cards:next.players[0].zones.hand}];h.scene.update(next);h.tick(0);h.tick(1075);
      const ghosts=models(h).filter(record=>record.face.userData.kind==='presentation-card');assert.equal(ghosts.length,2);
      let released=0;for(const record of ghosts)record.material.addEventListener('dispose',()=>released++);
      if(change==='disable')h.scene.update({...next,animations_enabled:false});
      else if(change==='seek')h.scene.update(next,{seek:true});
      else h.scene.update({...next,board:{viewer_side:1}});
      h.tick(1);assert.equal(released,2);assert.equal(models(h).filter(record=>record.face.userData.kind==='presentation-card').length,0);
      assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(visible(h).length,2);
      for(const record of visible(h))assert.ok(record.group.position.distanceTo(record.target.position)<1e-7);
      if(change==='disable'){h.scene.update(next);h.tick(500);assert.equal(h.callbacks.sound.filter(([name])=>name==='shuffle_hand').length,1);}
    } finally {h.scene.dispose();}
  });
}
