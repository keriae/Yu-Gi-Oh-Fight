import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';
import {nativeMovementEvents} from '../../../clients/web/duel-movement.js';

const publicCode=46986414;
const deck=count=>Array.from({length:count},(_,sequence)=>({code:0,location:1,sequence,position:8}));

test('native public draw positions keep only marked opponent arrivals face up',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true});base.players[1].zones.deck=deck(3);
  try {
    h.scene.update(base);h.tick(1000);
    const next=structuredClone(base);next.revision=1;next.players[1].zones.deck=deck(1);
    next.players[1].zones.hand=[{code:publicCode,location:2,sequence:0,position:5},
      {code:0,location:2,sequence:1,position:8}];
    next.events=[{id:1,type:'draw',player:1,count:2,cards:[{code:publicCode,position:5},{code:0}]}];
    const moves=nativeMovementEvents(next.events,next);
    assert.equal(moves[0].to_position,5);assert.equal(moves[0].to_public_hand,true);
    assert.equal(moves[1].to_public_hand,undefined);
    h.scene.update(next);h.tick(0);
    const arrivals=h.objects(object=>object.userData.kind==='presentation-card').map(object=>object.userData.record),
      shown=arrivals.find(record=>record.motion.movementStep.toCard.sequence===0),
      hidden=arrivals.find(record=>record.motion.movementStep.toCard.sequence===1);
    assert.equal(shown.motion.movementStep.toCard.code,publicCode);
    assert.equal(shown.motion.handArrival.toFaceDown,false);
    assert.equal(hidden.motion.movementStep.toCard.code,0);
    assert.equal(hidden.motion.handArrival.toFaceDown,true);
    h.tick(250);assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

test('a publicly exposed opponent hand keeps its source face when returned to a concealed deck',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true});
  base.players[1].zones.hand=[{code:publicCode,location:2,sequence:0,position:5}];
  try {
    h.scene.update(base);h.tick(1000);
    const next=structuredClone(base);next.revision=1;next.players[1].zones.hand=[];next.players[1].zones.deck=deck(1);
    next.events=[{id:1,type:'move',from:{player:1,location:2,sequence:0},to:{player:1,location:1,sequence:0},
      from_position:5,to_position:10,from_public_hand:true,reason:0x40,card:{code:publicCode}}];
    h.scene.update(next);h.tick(0);
    const record=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
    assert.equal(record.motion.movementStep.fromCard.code,publicCode);
    assert.equal(record.motion.movementStep.toCard.code,0,'a public source does not reveal a concealed destination');
    h.tick(400);assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

test('a reversed deck top alone never marks the destination hand publicly exposed',()=>{
  const state=snapshot({hand:0,animations:true});state.players[1].zones.deck=deck(1);
  state.players[1].zones.hand=[{code:0,location:2,sequence:0,position:8}];
  const move=nativeMovementEvents([{id:1,type:'draw',player:1,count:1,deck_reversed:true,from_position:1,cards:[{code:publicCode}]}],state)[0];
  assert.equal(move.card.code,publicCode);assert.equal(move.to_public_hand,undefined);
  const ordinary=nativeMovementEvents([{id:1,type:'draw',player:1,count:1,cards:[{code:publicCode,position:1}]}],state)[0];
  assert.equal(ordinary.to_public_hand,undefined,'ordinary attack-position1 is not the complete public hand mask5');
});
