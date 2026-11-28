/** Draw/search plus SHUFFLE_HAND is the common path that retains movement
 * history. Invisible hand labels must not allocate large canvas surfaces. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const BLUE_EYES=89631139,ASH=14558127,VEILER=97268402;
const models=h=>h.objects(object=>['card','presentation-card'].includes(object.userData.kind)).map(object=>object.userData.record);
const canvasPixels=nodes=>nodes.reduce((sum,node)=>sum+(node.width||0)*(node.height||0),0);

function arrivingHand(source) {
  const canvases=[],h=harness({onElement(node){if(node.tag==='canvas')canvases.push(node);}}),
    base=snapshot({hand:5,animations:true});
  base.revision=1;
  base.players[0].zones.hand.forEach((card,index)=>Object.assign(card,{code:index%2?ASH:VEILER,position:5}));
  if(source==='grave')base.players[0].zones.grave=[{...base.players[0].zones.hand[0],code:BLUE_EYES,location:16,position:1,sequence:0}];
  h.scene.update(base);for(const request of h.requests)request.finish();h.tick(1000);
  const next=structuredClone(base);next.revision=2;
  next.players[0].zones.hand.push({...next.players[0].zones.hand[0],code:BLUE_EYES,sequence:5});
  if(source==='deck')next.players[0].zones.deck.pop();
  else next.players[0].zones.grave=[];
  next.players[0].zones.hand.reverse().forEach((card,sequence)=>card.sequence=sequence);
  next.events=[source==='deck'?{id:1,type:'draw',native_message:90,player:0,count:1,cards:[{code:BLUE_EYES}]}:
    {id:1,type:'move',native_message:50,from:{player:0,location:16,sequence:0},to:{player:0,location:2,sequence:5},from_position:1,to_position:5,card:{code:BLUE_EYES}},
    {id:2,type:'shuffle_hand',native_message:33,player:0,count:6,cards:next.players[0].zones.hand}];
  return {h,next,canvases};
}

for(const source of ['deck','grave'])test(`${source==='deck'?'DRAW':'grave recovery'} followed by a full hand shuffle avoids invisible number canvases`,()=>{
  const {h,next,canvases}=arrivingHand(source),before=canvases.length;
  try {
    h.scene.update(next);for(const request of h.requests)request.finish();
    // Before the fix, DRAW + a six-card shuffle created 29 canvases and
    // 26,624,000 pixels, almost all unused field-status number surfaces.
    assert.ok(canvasPixels(canvases.slice(before))<1_000_000,'movement setup may update small pile counters, but cannot allocate hidden hand label surfaces');
    for(let frame=0;frame<240&&h.scene.pendingPresentationDuration>0;frame++) {
      h.tick(25);
      for(const record of models(h))if(record.zone==='hand'||record.zone==='deck')
        assert.equal(record.annotation,null,'animation-time hand/deck cards have no field status resources');
    }
    assert.equal(h.scene.pendingPresentationDuration,0,'the optimized allocation path still completes the native sequence');
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0,'temporary travel models release cleanly');
    const hand=models(h).filter(record=>record.zone==='hand');
    assert.equal(hand.length,6);
    assert.deepEqual(hand.sort((a,b)=>a.card.sequence-b.card.sequence).map(record=>record.card.code),next.players[0].zones.hand.map(card=>card.code));
    assert.ok(hand.every(record=>record.group.visible&&record.group.position.distanceTo(record.target.position)<1e-7));
    assert.ok(canvasPixels(canvases.slice(before))<1_000_000,'neither the texture gate nor shuffle completion builds unused field labels');
  } finally {assert.doesNotThrow(()=>h.scene.dispose(),'cards without annotations still dispose normally');}
});

test('a shuffled hand card builds its native field labels only when it actually arrives face up',()=>{
  const {h,next}=arrivingHand('deck');
  try {
    h.scene.update(next);for(const request of h.requests)request.finish();
    for(let frame=0;frame<240&&h.scene.pendingPresentationDuration>0;frame++)h.tick(25);
    const field=structuredClone(next);field.revision=3;
    const card=field.players[0].zones.hand.shift();
    field.players[0].zones.hand.forEach((value,sequence)=>value.sequence=sequence);
    field.players[0].zones.monster=[{...card,location:4,sequence:0,position:1,type:0x11,level:8,atk:3000,def:2500}];
    field.events=[{id:3,type:'move',native_message:50,from:{player:0,location:2,sequence:0},to:{player:0,location:4,sequence:0},from_position:5,to_position:1,card:field.players[0].zones.monster[0]}];
    h.scene.update(field);
    const arriving=models(h).find(record=>record.zone==='monster'&&record.card.code===BLUE_EYES);
    assert.ok(arriving);
    assert.equal(arriving.annotation,null,'the hidden future field model does not allocate status graphics during the hand shuffle/departure');
    for(let frame=0;frame<240&&h.scene.pendingPresentationDuration>0;frame++)h.tick(25);
    h.tick(0);
    assert.ok(arriving.annotation?.visible,'the face-up field card gains its normal native annotation');
    assert.equal(arriving.annotation.userData.text,'3000/2500');
    assert.equal(arriving.annotation.nativeElements.badges.level.group.visible,true);
    assert.ok(models(h).filter(record=>record.zone==='hand').every(record=>record.annotation===null));
    let disposed=0;arriving.annotation.traverse(object=>object.geometry?.addEventListener('dispose',()=>disposed++));
    h.scene.dispose();
    assert.equal(disposed,8,'each allocated native field label geometry is released once');
  } finally {h.scene.dispose();}
});
