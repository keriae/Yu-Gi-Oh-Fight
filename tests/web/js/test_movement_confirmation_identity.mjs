import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {nativeMovementEvents} from '../../../clients/web/duel-movement.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const fixtures=JSON.parse(fs.readFileSync(new URL('../fixtures/native-movement-identity-wire.json',import.meta.url),'utf8')).scenarios;
const HOST=84013237,MATERIAL=74677422,BLUE_EYES=89631139;
const ref=(player,location,sequence)=>({player,location,sequence});
const move=(id,from,to,card)=>({id,type:'move',from,to,from_position:1,to_position:1,...(card?{card}: {})});
const confirm=(id,at,card)=>({id,type:'confirm',native_message:31,player:at.player,count:1,cards:[{index:0,at,card}]});
const clone=value=>structuredClone(value);
const models=h=>h.objects(object=>['card','presentation-card'].includes(object.userData.kind)).map(object=>object.userData.record);

function perspective(fixture,owner,viewer) {
  const remap=value=>Array.isArray(value)?value.map(remap):value&&typeof value==='object'?
    Object.fromEntries(Object.entries(value).map(([key,item])=>[key,key==='player'&&typeof item==='number'?owner?1-item:item:remap(item)])):value;
  const states=[fixture.before,fixture.after].map(value=>remap(clone(value)));
  for(const state of states) {
    if(owner)state.players.reverse();
    state.board.viewer_side=viewer;
    if(viewer!==owner)for(const event of state.events)if(event.type==='confirm'&&event.native_message===31)event.cards=[];
  }
  return states;
}

for(const [name,fixture] of Object.entries(fixtures)) {
  test(`real core ${name} keeps each movement's message-time identity`,()=>{
    const saved=clone(fixture.after),planned=nativeMovementEvents(fixture.after.events,fixture.after,{handShuffles:true});
    for(const event of fixture.after.events.filter(event=>event.type==='move'||event.type==='position'))
      assert.equal(planned.find(value=>value.id===event.id).card?.code,event.card?.code);
    assert.deepEqual(fixture.after,saved,'planning must not edit the source wire descriptors');
  });
}

for(const actor of [0,1]) {
  test(`real Extra shuffle cannot expose an earlier hidden return to actor ${actor}`,()=>{
    const [before,after]=perspective(fixtures['extra-shuffle-confirm'],actor,actor),shown=[],confirmed=[],
      h=harness({playerId:after.players[actor].id,onPresentationCard:entry=>shown.push(entry),
        onConfirmCards:event=>confirmed.push(event.cards.map(entry=>entry.card.code))});
    try {
      h.scene.update(before);h.tick(1000);h.scene.update(after);h.tick(0);
      const ghost=models(h).find(record=>record.motion?.movementStep.event.type==='move');
      assert.ok(ghost);
      assert.equal(ghost.motion.movementStep.fromCard.code,0,'the hidden banished departure has no public identity');
      assert.equal(ghost.motion.movementStep.toCard.code,0,'the old Extra arrival stays hidden after its slot is shuffled');
      for(let frame=0;frame<70;frame++)h.tick(100);
      assert.deepEqual(shown.filter(entry=>entry.event.type==='move'),[],'the later slot reveal cannot announce the old MOVE as another card');
      assert.deepEqual(confirmed,[after.events.find(event=>event.type==='confirm').cards.map(entry=>entry.card.code)]);
      assert.equal(confirmed[0].length,11,'the independent confirmation still reveals the complete Extra list');
      assert.equal(h.scene.pendingPresentationDuration,0);
    } finally {h.scene.dispose();}
  });
}

for(const owner of [0,1])for(const viewer of [0,1]) {
  test(`material confirmation preserves the host scene for owner ${owner}, viewer ${viewer}`,()=>{
    const [before,after]=perspective(fixtures['overlay-confirm'],owner,viewer),shown=[],
      h=harness({playerId:after.players[viewer].id,onPresentationCard:entry=>shown.push(entry)});
    try {
      h.scene.update(before);h.tick(1000);h.scene.update(after);h.tick(0);
      const ghosts=models(h).filter(record=>record.face.userData.kind==='presentation-card'),
        host=ghosts.find(record=>record.motion?.movementStep.event.type==='position'),
        material=ghosts.find(record=>record.motion?.movementStep.event.from_overlay);
      assert.ok(host&&material);assert.notEqual(host,material);
      assert.equal(host.motion.movementStep.fromCard.code,HOST);
      assert.equal(host.motion.movementStep.toCard.code,HOST);
      assert.equal(material.motion.movementStep.fromCard.code,MATERIAL);
      assert.equal(host.finalRecord.card.code,HOST);
      for(let frame=0;frame<50&&!shown.some(entry=>entry.event.type==='position');frame++)h.tick(100);
      assert.equal(shown.find(entry=>entry.event.type==='position')?.card.code,HOST);
      assert.equal(host.card.code,HOST);
      assert.equal(host.material.map,h.requests.find(request=>request.url===`/card-image/${HOST}?width=352`).texture,'the moving field card retains its real artwork');
      for(let frame=0;frame<50;frame++)h.tick(100);
      assert.equal(h.scene.pendingPresentationDuration,0);
      assert.equal(models(h).filter(record=>record.face.userData.kind==='presentation-card').length,0);
      assert.equal(models(h).find(record=>record.zone==='monster').card.code,HOST);
    } finally {h.scene.dispose();}
  });

  test(`post-shuffle decktop confirmation preserves the returning scene card for owner ${owner}, viewer ${viewer}`,()=>{
    const [before,after]=perspective(fixtures['deck-shuffle-confirm'],owner,viewer),confirmed=[],
      h=harness({playerId:after.players[viewer].id,onConfirmCard:entry=>confirmed.push(entry.card.code)});
    try {
      h.scene.update(before);h.tick(1000);h.scene.update(after);h.tick(0);
      const ghost=models(h).find(record=>record.motion?.movementStep.event.type==='move');
      assert.ok(ghost);assert.equal(ghost.motion.movementStep.fromCard.code,MATERIAL);
      assert.equal(ghost.card.code,MATERIAL);
      assert.equal(ghost.material.map,h.requests.find(request=>request.url===`/card-image/${MATERIAL}?width=352`).texture,'the grave departure shows the returned card before it turns over');
      for(let frame=0;frame<70;frame++)h.tick(100);
      assert.deepEqual(confirmed,[BLUE_EYES],'the separately shuffled top card is still revealed normally');
      assert.equal(h.scene.pendingPresentationDuration,0);
      assert.equal(models(h).filter(record=>record.face.userData.kind==='presentation-card').length,0);
    } finally {h.scene.dispose();}
  });
}

for(const rawOverlay of [false,true])for(const sameCode of [false,true]) {
  test(`overlay departure never borrows the host trail with raw bit ${rawOverlay}, same code ${sameCode}`,()=>{
    const at=ref(0,4,0),to=ref(0,16,0),code=sameCode?HOST:MATERIAL,
      host={code:HOST,atk:2500,name:'host snapshot'},material={code,atk:9000,name:'material snapshot'},
      events=[{id:1,type:'position',at,from_position:1,position:4,card:host},
        {...move(2,{...at,location:rawOverlay?132:4},to),from_position:0,...(rawOverlay?{}:{from_overlay:true})},
        confirm(3,to,material)],planned=nativeMovementEvents(events,snapshot());
    assert.deepEqual(planned[0].card,host);
    assert.deepEqual(planned[1].card,material,'a later confirmation may fill this unknown material itself');
  });
}

test('an overlay short confirmation cannot identify a preceding host position',()=>{
  const at=ref(0,4,0),card={code:HOST,atk:2500},
    events=[{id:1,type:'position',at,from_position:1,position:4,card},confirm(2,{...at,location:132},{code:MATERIAL})];
  assert.deepEqual(nativeMovementEvents(events,snapshot())[0].card,card);
});

for(const nativeMessage of [32,34])for(const player of [0,1]) {
  test(`native deck boundary ${nativeMessage} forgets only player ${player}'s pre-shuffle unknown slot`,()=>{
    const own=ref(player,1,0),other=ref(1-player,1,0),
      events=[move(1,ref(player,32,0),own),move(2,ref(1-player,32,0),other),
        {id:3,type:'shuffle_deck',native_message:nativeMessage,player},
        confirm(4,own,{code:MATERIAL}),confirm(5,other,{code:BLUE_EYES})],planned=nativeMovementEvents(events,snapshot());
    assert.equal(planned[0].card,undefined,'the new top identity cannot expose an earlier concealed source');
    assert.equal(planned[1].card.code,BLUE_EYES,'an unrelated player retains their normal confirmation trail');
  });
}

test('same-name deck copies cannot supply each other\'s pre-shuffle descriptor',()=>{
  const at=ref(0,1,0),old={code:BLUE_EYES,name:'same name',atk:4700},
    events=[move(1,ref(0,4,0),at,old),{id:2,type:'shuffle_deck',native_message:32,player:0},
      confirm(3,at,{code:BLUE_EYES,name:'same name',atk:3000})];
  assert.deepEqual(nativeMovementEvents(events,snapshot())[0].card,old);
});

for(const player of [0,1])for(const position of [undefined,0,2,8,10]) {
  test(`Extra shuffle forgets player ${player}'s uncertain arrival at position ${position}`,()=>{
    const unknown=ref(player,64,0),known=ref(player,64,1),other=ref(1-player,64,0),
      old={code:BLUE_EYES,atk:4700},events=[
        {...move(1,ref(player,32,0),unknown),to_position:position},
        {...move(2,ref(player,32,1),known,old),to_position:position},
        {...move(3,ref(1-player,32,0),other),to_position:8},
        {id:4,type:'shuffle_extra',native_message:39,player},
        confirm(5,unknown,{code:MATERIAL}),confirm(6,known,{code:BLUE_EYES,atk:3000,name:'another copy'}),
        confirm(7,other,{code:HOST})],planned=nativeMovementEvents(events,snapshot());
    assert.equal(planned[0].card,undefined,'the later concealed slot does not identify an old source');
    assert.deepEqual(planned[1].card,old,'even a same-code reveal cannot enrich a different old concealed copy');
    assert.equal(planned[2].card.code,HOST,'the unrelated player retains their own arrival trail');
  });
}

for(const player of [0,1])for(const position of [1,4,5]) {
  test(`Extra shuffle retains player ${player}'s fixed faceup arrival at position ${position}`,()=>{
    const known=ref(player,64,0),unknown=ref(player,64,1),old={code:BLUE_EYES,atk:4700},
      events=[{...move(1,ref(player,4,0),known,old),to_position:position},
        {...move(2,ref(player,4,1),unknown),to_position:position},
        {id:3,type:'shuffle_extra',native_message:39,player},
        confirm(4,known,{code:BLUE_EYES,name:'fixed faceup copy',atk:3000}),
        confirm(5,unknown,{code:MATERIAL,name:'fixed faceup arrival'})],planned=nativeMovementEvents(events,snapshot());
    assert.deepEqual(planned[0].card,{name:'fixed faceup copy',...old},'faceup Extra stays fixed and can receive missing data without replacing old properties');
    assert.equal(planned[1].card.code,MATERIAL,'the explicit faceup slot remains a valid physical identity even if its descriptor was absent');
  });
}

test('Extra shuffle uses the latest destination position for a returning faceup trail',()=>{
  const at=ref(0,64,0),field=ref(0,4,0),old={code:BLUE_EYES,atk:4700},
    events=[move(1,ref(0,32,0),field,old),{...move(2,field,at,old),to_position:8},
      {id:3,type:'shuffle_extra',native_message:39,player:0},
      confirm(4,at,{code:BLUE_EYES,name:'shuffled copy',atk:3000})],planned=nativeMovementEvents(events,snapshot());
  assert.deepEqual(planned.map(event=>event.card),[old,old]);
});

test('ordinary search confirmations still identify each unknown arrival by its own intermediate GPS',()=>{
  const a=ref(0,2,0),b=ref(0,2,1),first={code:BLUE_EYES,name:'copy 1'},second={code:BLUE_EYES,name:'copy 2'},
    events=[move(1,ref(0,1,1),a),move(2,ref(0,1,0),b),confirm(3,a,first),confirm(4,b,second),
      move(5,b,ref(0,16,0),second),confirm(6,ref(0,16,0),second)],planned=nativeMovementEvents(events,snapshot({hand:2}));
  assert.deepEqual(planned.map(event=>event.card),[first,second,second]);
});

test('confirmation enriches matching known data without replacing its message-time properties',()=>{
  const at=ref(0,2,0),known={code:BLUE_EYES,atk:4700},
    events=[move(1,ref(0,4,0),at,known),confirm(2,at,{code:BLUE_EYES,atk:3000,name:'青眼白龙'})],
    card=nativeMovementEvents(events,snapshot())[0].card;
  assert.equal(card.code,BLUE_EYES);assert.equal(card.atk,4700);assert.equal(card.name,'青眼白龙');
});

test('a later different explicit identity cannot rewrite a known source descriptor',()=>{
  const at=ref(0,2,0),known={code:BLUE_EYES,atk:4700},
    events=[move(1,ref(0,4,0),at,known),confirm(2,at,{code:MATERIAL,atk:0})];
  assert.deepEqual(nativeMovementEvents(events,snapshot())[0].card,known);
});
