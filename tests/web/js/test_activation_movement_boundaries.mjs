import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeChainResolveSpec,nativeChainPlaybackDuration} from '../../../clients/web/native-chain-resolve.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

test('an activation ending as its cost MOVE begins retains the movement parent without a destination flash',()=>{
  const h=harness(),base=snapshot({hand:1,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const card={...base.players[0].zones.hand[0],player:0},at={player:0,location:2,sequence:0},next=structuredClone(base);
    next.revision=1;next.players[0].zones.hand=[];next.players[0].zones.grave=[{...card,location:16,position:1}];
    next.events=[{id:1,type:'chain',number:1,at,card},
      {id:2,type:'move',from:at,to:{player:0,location:16,sequence:0},from_position:1,to_position:1,card:{...card,location:16,position:1}}];
    h.scene.update(next);h.tick(1);
    const record=h.objects(object=>object.userData.kind==='presentation-card').find(object=>object.userData.record.motion?.movementStep)?.userData.record;
    assert.ok(record,'the pending cost keeps the original card as a movement ghost');
    h.tick(550);
    assert.equal(record.activation,null);
    assert.ok(record.motion,'the cost MOVE has only just begun');
    assert.ok(record.group.position.distanceTo(record.motion.from)<2,'the ending activation must preserve the just-evaluated MOVE parent');
    const endFrame=record.group.position.clone();h.tick(16);
    assert.ok(record.group.position.distanceTo(endFrame)<5,'the next frame continues smoothly from the same source');
  } finally {h.scene.dispose();}
});

test('field activation starts at its source scale while a later grave MOVE has a different target scale',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),card={code:83764718,player:0,location:8,sequence:0,position:1,type:2};
  try {
    base.players[0].zones.spell=[card];h.scene.update(base);h.tick(1000);
    const next=structuredClone(base),at={player:0,location:8,sequence:0};next.revision=1;
    next.players[0].zones.spell=[];next.players[0].zones.grave=[{...card,location:16}];
    next.events=[{id:1,type:'chain',number:1,at,card},
      {id:2,type:'move',from:at,to:{player:0,location:16,sequence:0},from_position:1,to_position:1,card:{...card,location:16}}];
    h.scene.update(next);h.tick(0);
    const record=h.objects(object=>object.userData.kind==='presentation-card').find(object=>object.userData.record.activation)?.userData.record;
    assert.ok(record);
    assert.equal(record.target.scale,1,'the grave destination uses the ordinary card scale');
    assert.ok(Math.abs(record.group.scale.x-.8)<1e-8,'AnimationActivate starts with the spell source scale, before its cost moves it');
  } finally {h.scene.dispose();}
});

test('a resolving effect negation keeps its field instance until the native resolve and negate animations finish',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const card={...base.players[0].zones.monster[0],player:0},at={player:0,location:4,sequence:0},next=structuredClone(base);
    next.revision=1;next.players[0].zones.monster=[];next.players[0].zones.grave=[{...card,location:16}];
    const resolving={id:1,type:'chain_resolving',number:2,chain_count:2,at,card,
      links:[{number:1,controller:1,card:{code:14558127},at:{player:1,location:8,sequence:0}},
        {number:2,controller:0,card,at}],resolving_negation:true,disabled_in_chain:false,activation_negated:false,card_changed:false};
    next.events=[resolving,{id:2,type:'move',from:at,to:{player:0,location:16,sequence:0},from_position:1,to_position:1,card:{...card,location:16}},
      {id:3,type:'chain_solved',number:2},{id:4,type:'chain_end'}];
    const duration=nativeChainPlaybackDuration(nativeChainResolveSpec(resolving,next).duration);
    h.scene.update(next);h.tick(1);
    const record=h.objects(object=>object.userData.kind==='presentation-card').find(object=>object.userData.record.motion?.movementStep)?.userData.record;
    assert.ok(record,'a new resolving message alone is enough to retain the field instance for its later MOVE');
    h.tick(duration/2);
    assert.equal(record.zone,'monster');assert.equal(record.motion.presentationStarted,undefined);
    assert.ok(record.group.position.distanceTo(record.motion.from)<1e-8);
    h.tick(duration/2+100);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='SE_EFFECT_INVALID').length,1);
    assert.ok(h.objects(object=>object.userData.kind==='native-effect-negated').length>0,'the original field card shows the native negate particle');
    assert.equal(record.motion.presentationStarted,undefined,'the cost cannot start before the negate animation finishes');
    h.tick(400);
    assert.equal(h.objects(object=>object.userData.kind==='native-effect-negated').length,0);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='move').length,1);
  } finally {h.scene.dispose();}
});
