import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const materialCode=74677422;
function setup(player) {
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true});
  if(player===1){base.players[1].zones.monster=base.players[0].zones.monster;base.players[0].zones.monster=[];}
  base.players[player].zones.monster[0].materials=[materialCode,materialCode,materialCode];
  h.scene.update(base);h.tick(1000);
  const host=h.objects(object=>object.userData.kind==='card')[0].userData.record;
  const next=structuredClone(base);next.revision=1;
  const at={player,location:0x84,sequence:0,material_index:2};
  next.events=[{id:1,type:'chain_negated',native_message:76,number:1,at,card:{code:materialCode,...at}}];
  return {h,host,next};
}

test('an overlay effect negation shows the material without borrowing its host model or artwork',()=>{
  for(const player of [0,1]) {
    const {h,host,next}=setup(player),originalMap=host.material.map;
    try {
      h.scene.update(next);h.tick(0);
      assert.equal(host.activation,undefined,'the host was not negated');
      assert.equal(host.material.map,originalMap,'the material code cannot replace the host artwork');
      const material=h.objects(object=>object.userData.kind==='presentation-card')[0]?.userData.record;
      assert.ok(material?.activation?.negated,'a separate material model performs the negation');
      assert.equal(material.card.location,0x84);assert.equal(material.card.material_index,2);
      assert.equal(material.card.code,materialCode);assert.equal(material.card.position,1);
      assert.ok(material.target.position.x>host.target.position.x,'the material keeps its native overlay offset');
      h.tick(1101);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
    } finally {h.scene.dispose();}
  }
});

test('an overlay negation and its detach reuse one material instance while leaving the host alone',()=>{
  const {h,host,next}=setup(0);
  try {
    next.events.push({id:2,type:'move',from:{player:0,location:4,sequence:0},to:{player:0,location:16,sequence:0},
      from_overlay:true,to_overlay:false,from_position:2,to_position:1,reason:0x40,card:{code:materialCode}});
    next.players[0].zones.monster[0].materials.pop();
    next.players[0].zones.grave=[{code:materialCode,location:16,sequence:0,position:1}];
    h.scene.update(next);h.tick(0);
    const materials=h.objects(object=>object.userData.kind==='presentation-card').map(object=>object.userData.record);
    assert.equal(materials.length,1);assert.ok(materials[0].activation);
    assert.equal(materials[0].motion.movementStep.fromCard.material_index,2);
    assert.equal(host.activation,undefined);
    h.tick(2500);assert.equal(h.scene.pendingPresentationDuration,0);
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
  } finally {h.scene.dispose();}
});
