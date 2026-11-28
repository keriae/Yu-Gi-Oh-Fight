import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const token={code:73915052,type:0x4011,level:1,atk:0,def:0,location:4,sequence:1,position:4};

test('a generated token stays in its native field slot through the 500ms create boundary',()=>{
  for(const player of [0,1]) {
    const h=harness(),base=snapshot({hand:0,monster:true,animations:true});
    if(player===1){base.players[1].zones.monster=base.players[0].zones.monster;base.players[0].zones.monster=[];}
    try {
      h.scene.update(base);h.tick(1000);
      const next=structuredClone(base);next.revision=1;next.players[player].zones.monster.push(token);
      next.events=[{id:1,type:'move',from:{player,location:0,sequence:0},to:{player,location:4,sequence:1},
        from_position:0,to_position:4,from_overlay:false,to_overlay:false,reason:0x800,card:token},
        {id:2,type:'summon',player,position:4,kind:'special',at:{player,location:4,sequence:1},card:token}];
      h.scene.update(next);h.tick(0);
      const record=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.code===token.code)[0].userData.record;
      assert.ok(record.motion.from.distanceTo(record.target.position)<1e-8,'a token is created on its field, rather than travelling from a hand');
      assert.equal(record.motion.summon,null,'the token never enters an ordinary special-summon cutin');
      assert.equal(record.motion.duration,500);
      assert.equal(h.scene.pendingPresentationDuration,700,'creation waits500ms, then TokenPass waits200ms');
      assert.equal(h.callbacks.sound.filter(([name])=>name==='move').length,0,'creation does not manufacture an ordinary card-move sound');
      h.tick(500);h.tick(200);assert.equal(h.scene.pendingPresentationDuration,0);
    } finally {h.scene.dispose();}
  }
});

test('a destroyed token remains at its source through the native 200ms removal boundary',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true});base.players[0].zones.monster.push(token);
  try {
    h.scene.update(base);h.tick(1000);
    const record=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.code===token.code)[0].userData.record,
      origin=record.group.position.clone(),next=structuredClone(base);
    next.revision=1;next.players[0].zones.monster.pop();
    next.events=[{id:1,type:'move',from:{player:0,location:4,sequence:1},to:{player:0,location:0,sequence:0},
      from_position:4,to_position:0,from_overlay:false,to_overlay:false,reason:0x41,card:token}];
    h.scene.update(next);h.tick(0);
    assert.ok(h.objects(object=>object.userData.record===record).length>0,'removal retains its own transient source model');
    assert.ok(record.group.position.distanceTo(origin)<1e-8);
    assert.equal(h.scene.pendingPresentationDuration,200);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='move').length,0,'removal does not manufacture an ordinary card-move sound');
    h.tick(200);assert.equal(h.objects(object=>object.userData.record===record).length,0);
    assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});
