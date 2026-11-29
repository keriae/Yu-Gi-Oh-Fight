/** Native field interaction regressions. The shipped scene runs with real
 * Three.js geometry, projection and raycasting; only GPU/DOM rasterization
 * and time are stubbed. No server, account or saved user data is touched.
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "../../../clients/web/lib/three/three.module.min.js";
import { measureDuelViewport } from "../../../clients/web/duel-ui.js";
import { nativeHandArrivalPose } from "../../../clients/web/duel-native-motion.js";
import { nativeChainPlaybackDuration } from "../../../clients/web/native-chain-resolve.js";
import { nativeTemporalChangeDetector } from "../../../clients/web/native-duel-antialias.js";
import { LIGHT_DUEL_COURT } from "../../../clients/web/light-duel-court.js";
import {
  cardPosition,
  cardPose,
  cardStackHeight,
  resolveSceneHit,
  sceneCameraSettings,
} from "../../../clients/web/duel-scene.js";
import {harness, snapshot, nativeInstrumentMetadata, nativeInstrumentBytes} from "./helpers/duel-scene-harness.mjs";
test('native baked fixtures load asynchronously and retain their phase and pile colliders when exact geometry arrives',async()=>{
  let release;const gate=new Promise(resolve=>{release=resolve;});
  const requests=[],h=harness({buffers:new Map(),fetch:async url=>{
    requests.push(url);
    if(url.endsWith('.json')){await gate;return {ok:true,json:async()=>nativeInstrumentMetadata};}
    return {ok:true,arrayBuffer:async()=>nativeInstrumentBytes.buffer.slice(nativeInstrumentBytes.byteOffset,nativeInstrumentBytes.byteOffset+nativeInstrumentBytes.byteLength)};
  }});
  h.scene.update(snapshot());h.tick();
  assert.equal(h.objects(object=>object.userData.kind==='fixture').length,6);
  let completed=false;h.scene.ready.then(()=>{completed=true;});await Promise.resolve();assert.equal(completed,false);
  release();await h.scene.ready;h.tick();
  const fixtures=h.objects(object=>object.userData.kind==='fixture');assert.equal(fixtures.length,6);
  assert.ok(fixtures.every(object=>object.parent.userData.glow.geometry.attributes.position.count>1000));
  assert.equal(requests.length,2);h.scene.dispose();
});
test('native prohibited fields persist by absolute engine side across either camera view and clear on mask zero',()=>{
  for(const playerId of ['A','B']) {
    const h=harness({playerId}),state=snapshot({hand:0});
    state.board.disabled_fields=(1<<0)|(1<<29)|(1<<5);h.scene.update(state);h.tick();
    const selected=()=>h.objects(object=>object.userData.kind==='zone'&&object.userData.disabled?.visible);
    assert.deepEqual(selected().map(object=>[object.userData.player,object.userData.zone,object.userData.sequence]).sort(),[[0,'monster',0],[1,'spell',5]]);
    h.scene.update({...state,revision:2});h.tick();assert.equal(selected().length,2);
    h.scene.update({...state,revision:3,board:{...state.board,disabled_fields:0}});h.tick();assert.equal(selected().length,0);h.scene.dispose();
  }
});

test('field counter labels show the native first counter on monsters and spells and remove an expired count',()=>{
  const h=harness(),state=snapshot({hand:0,monster:true});state.players[0].zones.monster[0].counters=[(3<<16)|1,(2<<16)|0x1002];
  state.players[0].zones.spell=[{code:55144522,location:8,sequence:2,position:1,type:2,counters:[(7<<16)|0x1002]}];
  h.scene.update(state);h.tick();
  const labels=()=>h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record.annotation.nativeElements.badges.counter.group);
  assert.deepEqual(labels().map(group=>[group.visible,group.userData.counter.type,group.userData.counter.count]),[[true,1,3],[true,0x1002,7]]);
  state.players[0].zones.monster[0].counters=[];state.players[0].zones.spell[0].counters=[];h.scene.update({...state,revision:2});h.tick();
  assert.ok(labels().every(group=>!group.visible));h.scene.dispose();
});

test('reversed decks expose exactly one public physical top box and restore the complete hidden stack on reversal end',()=>{
  const h=harness(),state=snapshot({hand:0});state.players[0].zones.deck=state.players[0].zones.deck.map((card,sequence)=>({...card,location:1,sequence,position:8}));
  state.players[0].zones.deck[39]={...state.players[0].zones.deck[39],code:89631139};state.board.deck_reversed=true;
  h.scene.update(state);h.tick();
  const top=h.objects(object=>object.userData.kind==='native-deck-top'&&object.visible)[0];assert.ok(top);assert.equal(top.userData.card.code,89631139);
  const body=top.parent.children.find(object=>object.isInstancedMesh);assert.equal(body.count,39);
  assert.equal(top.material[2].map,h.requests.find(request=>request.url==='/card-image/89631139?width=352').texture);
  const matrix=new THREE.Matrix4();body.getMatrixAt(38,matrix);assert.ok(top.position.y>new THREE.Vector3().setFromMatrixPosition(matrix).y);
  h.scene.update({...state,revision:2,board:{...state.board,deck_reversed:false}});h.tick();assert.equal(top.visible,false);assert.equal(body.count,40);h.scene.dispose();
});

test('an opponent reversed draw shows only the already public top source and conceals both final hand cards',()=>{
  const h=harness(),state=snapshot({hand:0,animations:true});state.board.deck_reversed=true;
  state.players[1].zones.deck=Array.from({length:3},(_,sequence)=>({code:sequence===2?89631139:0,location:1,sequence,position:8}));
  h.scene.update(state);h.tick(1000);
  const next={...state,revision:2,players:state.players.map(player=>({...player,zones:{...player.zones}})),events:[{id:1,type:'draw',player:1,count:2,deck_reversed:true,from_position:1,cards:[{code:89631139},{code:0}]}]};
  next.players[1].zones.deck=[{code:38517737,location:1,sequence:0,position:8}];next.players[1].zones.hand=[{code:0,location:2,sequence:0,position:1},{code:0,location:2,sequence:1,position:1}];
  h.scene.update(next);h.tick(1);
  const steps=h.objects(object=>object.userData.kind==='presentation-card'&&object.userData.record.motion?.movementStep?.event.type==='draw').map(object=>object.userData.record.motion.movementStep).sort((a,b)=>a.toCard.sequence-b.toCard.sequence);
  assert.equal(steps.length,2);assert.deepEqual(steps.map(step=>step.fromCard.code),[89631139,0]);assert.deepEqual(steps.map(step=>step.toCard.code),[0,0]);
  assert.deepEqual(steps.map(step=>step.fromCard.position),[1,1]);
  for(let i=0;i<20;i++)h.tick(100);
  const hand=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand');assert.equal(hand.length,2);assert.ok(hand.every(object=>object.userData.record.card.code===0));h.scene.dispose();
});

test('native SWAP animates both independently captured field cards and keeps their final instances distinct',()=>{
  const h=harness(),state=snapshot({hand:0,monster:true,animations:true}),first={...state.players[0].zones.monster[0]},second={...first,code:38517737,sequence:1,position:4};
  state.players[0].zones.monster=[first,second];h.scene.update(state);h.tick(1000);
  const originals=h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record),a={player:0,location:4,sequence:0},b={...a,sequence:1},next={...state,revision:2,players:state.players.map(player=>({...player,zones:{...player.zones}})),events:[{id:1,type:'swap',native_message:55,moves:[{from:a,to:b,from_position:1,to_position:1,card:first},{from:b,to:a,from_position:4,to_position:4,card:second}]}]};
  next.players[0].zones.monster=[{...second,sequence:0},{...first,sequence:1}];h.scene.update(next);h.tick(1);
  const ghosts=h.objects(object=>object.userData.kind==='presentation-card'&&object.userData.record.motion?.movementStep?.event.swap).map(object=>object.userData.record);
  assert.equal(ghosts.length,2);assert.equal(new Set(ghosts.map(record=>record.finalRecord)).size,2);
  assert.deepEqual(ghosts.map(record=>record.card.code).sort(),[38517737,89631139]);
  for(let i=0;i<20;i++)h.tick(100);
  const final=h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record).sort((a,b)=>a.card.sequence-b.card.sequence);
  assert.deepEqual(final.map(record=>record.card.code),[38517737,89631139]);assert.equal(final[0],originals[1]);assert.equal(final[1],originals[0]);
  assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
});

test('holding native information reveals public icons and attack-position totals, then releases without exposing hidden cards',()=>{
  const h=harness(),state=snapshot({monster:true});
  state.players[0].zones.monster[0].type=1;state.players[0].zones.monster[0].attribute=16;
  state.players[1].zones.monster=[{code:0,position:8,location:4,sequence:0}];
  h.scene.update(state);h.tick();
  const root=h.objects(object=>object.name==='native-held-information')[0];assert.equal(root.visible,false);
  h.scene.setInfoHeld(true);h.tick();
  assert.equal(root.visible,true);assert.ok(root.children.some(object=>object.userData.text==='总 ATK 3000'));
  assert.ok(h.requests.some(request=>request.url==='/assets/mac-card-templates/attributeLight.png'));
  assert.equal(h.requests.some(request=>request.url==='/card-image/0'),false);
  state.players[0].zones.monster[0].position=4;h.scene.update(state);h.tick();
  assert.equal(root.children.some(object=>object.userData.text==='总 ATK 3000'),false);
  h.scene.setInfoHeld(false);h.tick();assert.equal(root.visible,false);h.scene.dispose();
});
test('native VeryLow shadow value zero retains card contact shadows while legacy false hides them',()=>{
  const h=harness(),state=snapshot({hand:1,monster:true});state.shadow=0;h.scene.update(state);h.tick();
  const records=h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record),field=records.find(record=>record.zone==='monster'),hand=records.find(record=>record.zone==='hand');
  assert.equal(field.shadow.visible,true);assert.equal(hand.shadow.visible,false);
  state.shadow=false;h.scene.update(state);h.tick();assert.equal(field.shadow.visible,false);
  state.shadow=0;h.scene.update(state);h.tick();assert.equal(field.shadow.visible,true);h.scene.dispose();
});
test('a newly created room deals the native opening draw once while resumed rooms and replay seeks keep their current hands',()=>{
  const state=snapshot({hand:5,animations:true});
  state.players[1].zones.hand=Array.from({length:5},(_,sequence)=>({code:0,position:8,location:2,sequence}));
  state.events=[{id:1,type:'draw',player:0,count:5},{id:2,type:'draw',player:1,count:5}];
  const opening=harness({openingDraw:true});opening.scene.update(state);
  // Geometry becomes visible on the first renderer frame, but records already
  // exist and the public event window reports its native duration immediately.
  opening.tick(1);
  const dealt=opening.objects(object=>object.userData.kind==='presentation-card'&&object.userData.record.motion?.movementStep?.toZone==='hand').map(object=>object.userData.record);
  assert.equal(dealt.length,10);assert.ok(dealt.every(record=>record.motion));
  assert.ok(opening.objects(object=>object.userData.kind==='card').every(object=>!object.parent.visible),'each final hand stays hidden while its deck instance travels');
  assert.ok(dealt.filter(record=>record.card.player===0).every(record=>record.motion.duration===500&&record.motion.appeal));
  assert.ok(dealt.filter(record=>record.card.player===1).every(record=>record.motion.duration===250&&!record.motion.appeal));
  assert.ok(opening.scene.pendingPresentationDuration>600);
  assert.equal(opening.callbacks.sound.filter(([name])=>name==='draw').length,1,'the second player waits for the first DRAW message');
  opening.tick(800);opening.scene.update(state);opening.tick(10);
  assert.equal(opening.callbacks.sound.filter(([name])=>name==='draw').length,2);
  opening.scene.update(state,{seek:true});opening.tick(10);
  assert.ok(opening.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand').every(object=>!object.userData.record.motion));
  opening.scene.dispose();
  const resumed=harness();resumed.scene.update(state);resumed.tick(10);
  assert.ok(resumed.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand').every(object=>!object.userData.record.motion));
  assert.equal(resumed.callbacks.sound.length,0);assert.equal(resumed.requests.some(request=>request.url==='/card-image/0'),false);resumed.scene.dispose();
});

test('presentation completion waits for the actual final frame when animation frames stop or the renderer is frame-limited',()=>{
  const h=harness({openingDraw:true}),state=snapshot({hand:5,animations:true});state.revision=1;state.frame_limit=10;state.events=[{id:1,type:'draw',player:0,count:5}];
  h.scene.update(state);h.tick(1);h.advanceTime(800);
  assert.ok(h.scene.pendingPresentationDuration>0,'an elapsed deadline does not acknowledge an unprocessed draw');
  h.tick(0);assert.equal(h.scene.pendingPresentationDuration,0);
  h.scene.update(state);assert.equal(h.scene.pendingPresentationDuration,0,'the same revision cannot re-arm a completed presentation');
  h.tick(1);
  const original=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand'&&object.userData.record.card.sequence===0)[0].userData.record;
  const remaining=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand').map(object=>object.userData.record).sort((a,b)=>a.card.sequence-b.card.sequence).slice(1);
  const monster={...state.players[0].zones.hand[0],location:4,sequence:2},next={...state,revision:2,players:state.players.map(player=>({...player,zones:{...player.zones}})),events:[...state.events,{id:2,type:'move',from:{player:0,location:2,sequence:0},to:{player:0,location:4,sequence:2},from_position:1,to_position:1,card:monster}]};
  next.players[0].zones.hand=state.players[0].zones.hand.slice(1).map((card,sequence)=>({...card,sequence}));next.players[0].zones.monster=[monster];
  h.scene.update(next);h.tick(99);
  const moved=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='monster')[0].userData.record;
  assert.equal(moved,original,'a duplicate hand card cannot steal the record reserved by the engine MOVE');
  assert.equal(moved.motion.duration,600);
  const reordered=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand').map(object=>object.userData.record).sort((a,b)=>a.card.sequence-b.card.sequence);
  assert.ok(reordered.length===remaining.length&&reordered.every((record,index)=>record===remaining[index]),'every remaining duplicate hand card shifts to the native next sequence');
  for(let index=0;index<5;index++)h.tick(99);h.tick(5);h.tick(2);
  // The motion can finish between two 10fps render slots; a completed canvas
  // render clears the final-frame marker rather than a timer alone.
  assert.ok(h.scene.pendingPresentationDuration>0,'the final pose has not yet reached a frame-limited canvas');
  h.tick(98);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
});

test('an effect DRAW animates only its two top-deck instances together after chain resolution and keeps the chain until they settle',()=>{
  const h=harness(),base=snapshot({hand:2,monster:true,animations:true});h.scene.update(base);h.tick(1000);
  const old=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand').map(object=>object.userData.record),at={player:0,location:4,sequence:0};
  const next=snapshot({hand:4,monster:true,animations:true});next.players[0].zones.deck.length=38;
  next.events=[{id:1,type:'chain_resolving',number:1,chain_count:2,at,links:[{number:1,controller:0,at,card:base.players[0].zones.monster[0]}]},{id:2,type:'draw',player:0,count:2},{id:3,type:'chain_solved',number:1},{id:4,type:'chain_end'}];
  h.scene.update(next);h.tick(1);
  const arrivals=h.objects(object=>object.userData.kind==='presentation-card'&&object.userData.record.motion?.movementStep?.toZone==='hand').map(object=>object.userData.record);
  assert.equal(arrivals.length,2);assert.equal(arrivals[0].motion.start,arrivals[1].motion.start);assert.equal(arrivals[0].motion.start,1000+nativeChainPlaybackDuration(950));
  assert.deepEqual(arrivals.map(record=>record.motion.movementStep.fromCard.sequence).sort(),[38,39]);
  assert.ok(arrivals.every(record=>record.motion.arc===5&&record.motion.duration===500&&record.motion.handArrival));
  assert.ok(old.every(record=>record.motion.arc===0&&record.motion.duration===100),'the existing hand only opens its fan');
  h.tick(nativeChainPlaybackDuration(950)-1);h.tick(150);
  const first=arrivals[0],pose=nativeHandArrivalPose(150,500),composition=first.motion.handArrival,
    expected=composition.fromPlane.clone().slerp(composition.plane,pose.planeProgress).multiply(new THREE.Quaternion().slerp(composition.fan,pose.fanProgress)).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),pose.turnAngle*Math.PI/180));
  assert.ok(first.group.quaternion.angleTo(expected)<1e-7,'the card rolls around the native long axis with independent plane/fan timings');
  h.tick(549);assert.ok(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1).length>0,'CHAIN_SOLVED waits through the appeal tail');
  h.tick(102);h.tick(1);assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
  const final=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand').map(object=>object.userData.record);
  assert.ok(old.every(record=>final.includes(record)));h.scene.dispose();
});

test('two searched cards move sequentially with the MOVE arc and confirmed identities despite a later hand shuffle',()=>{
  const h=harness(),base=snapshot({hand:1,animations:true});base.players[0].zones.hand[0].code=97268402;h.scene.update(base);h.tick(1000);
  const untouched=h.objects(object=>object.userData.kind==='card')[0].userData.record,next=snapshot({hand:0,animations:true}),codes=[89631139,38517737];
  next.players[0].zones.hand=[97268402,codes[1],codes[0]].map((code,sequence)=>({code,position:1,location:2,sequence}));next.players[0].zones.deck.length=38;
  next.events=codes.map((code,index)=>({id:index+1,type:'move',from:{player:0,location:1,sequence:7},to:{player:0,location:2,sequence:index+1},from_position:8,to_position:1}));
  next.events.push({id:3,type:'confirm',player:0,count:2,cards:codes.map((code,index)=>({index,at:{player:0,location:2,sequence:index+1},card:{code,position:1}}))});
  h.scene.update(next);h.tick(1);
  const arrivals=h.objects(object=>object.userData.kind==='presentation-card'&&object.userData.record.motion?.movementStep).map(object=>object.userData.record).sort((a,b)=>a.motion.start-b.motion.start);
  assert.equal(arrivals.length,2);assert.deepEqual(arrivals.map(record=>record.motion.start),[1000,1700]);assert.deepEqual(arrivals.map(record=>record.motion.arc),[20,20]);
  assert.deepEqual(arrivals.map(record=>record.motion.movementStep.toCard.code),codes);assert.deepEqual(arrivals.map(record=>record.finalRecord.card.sequence),[2,1]);
  assert.equal(untouched.motion.arc,0);assert.equal(untouched.motion.duration,100);
  for(let i=0;i<42;i++)h.tick(100);assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.code===97268402)[0].userData.record,untouched);h.scene.dispose();
});

test('grave recovery travels from the actual grave while shuffled original hand cards only reflow',()=>{
  const h=harness(),base=snapshot({hand:2,animations:true});base.players[0].zones.hand[0].code=97268402;base.players[0].zones.hand[1].code=14558127;
  const recovered={code:32991300,player:0,location:16,sequence:0,position:1};base.players[0].zones.grave=[recovered];h.scene.update(base);h.tick(1000);
  const original=h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record),next=snapshot({hand:0,animations:true});
  next.players[0].zones.hand=[97268402,recovered.code,14558127].map((code,sequence)=>({code,position:1,location:2,sequence}));
  next.events=[{id:1,type:'move',from:{player:0,location:16,sequence:0},to:{player:0,location:2,sequence:2},from_position:1,to_position:1,card:recovered}];
  h.scene.update(next);h.tick(1);
  const arrivals=h.objects(object=>object.userData.kind==='presentation-card').map(object=>object.userData.record);assert.equal(arrivals.length,1);
  const arrival=arrivals[0];assert.equal(arrival.motion.arc,20);assert.equal(arrival.motion.movementStep.fromZone,'grave');assert.equal(arrival.finalRecord.card.sequence,1);
  assert.equal(arrival.motion.handArrival.fromFaceDown,false);assert.ok(original.every(record=>record.motion?.arc===0));
  h.tick(800);h.tick(484);h.tick(101);assert.equal(h.scene.pendingPresentationDuration,0);assert.ok(original.every(record=>h.objects(object=>object.userData.record===record).length));h.scene.dispose();
});

test('a hand-only reordered snapshot never invents a deck draw without a native movement event',()=>{
  const h=harness(),base=snapshot({hand:2,animations:true});base.players[0].zones.hand[0].code=89631139;base.players[0].zones.hand[1].code=14558127;h.scene.update(base);h.tick(1000);
  const original=h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record),next=snapshot({hand:0,animations:true});
  next.players[0].zones.hand=[...base.players[0].zones.hand].reverse().map((card,sequence)=>({...card,sequence}));h.scene.update(next);h.tick(1);
  assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);assert.ok(original.every(record=>record.motion?.arc===0));assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,0);
  h.tick(101);assert.equal(h.scene.pendingPresentationDuration,0);assert.ok(original.every(record=>h.objects(object=>object.userData.record===record).length));h.scene.dispose();
});

test('a later snapshot queues its distinct DRAW behind the earlier travelling card and plays sound at the movement start',()=>{
  const h=harness(),base=snapshot({hand:1,animations:true});h.scene.update(base);h.tick(1000);
  const first=snapshot({hand:2,animations:true});first.players[0].zones.deck.length=39;first.events=[{id:1,type:'draw',player:0,count:1,cards:[{code:14558127}]}];first.players[0].zones.hand[1].code=14558127;
  h.scene.update(first);h.tick(100);assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,1);
  const next=snapshot({hand:3,animations:true});next.players[0].zones.deck.length=38;next.players[0].zones.hand[1].code=14558127;next.players[0].zones.hand[2].code=97268402;
  next.events=[...first.events,{id:2,type:'draw',player:0,count:1,cards:[{code:97268402}]}];h.scene.update(next);h.tick(1);
  const arrivals=h.objects(object=>object.userData.kind==='presentation-card'&&object.userData.record.motion?.movementStep).map(object=>object.userData.record).sort((a,b)=>a.motion.start-b.motion.start);
  assert.deepEqual(arrivals.map(record=>record.motion.start),[1000,1700]);assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,1);
  h.tick(599);assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,2);h.tick(801);h.tick(101);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
});

test('travelling DRAW backs retain the chosen player sleeve rather than reverting to the default sleeve',()=>{
  const h=harness(),base=snapshot({hand:1,animations:true});base.players[0].appearance={protector:{id:123,image:'/custom-sleeve.png'}};h.scene.update(base);h.tick(1000);
  const next=snapshot({hand:2,animations:true});next.players[0].appearance=base.players[0].appearance;next.players[0].zones.deck.length=39;next.events=[{id:1,type:'draw',player:0,count:1}];
  h.scene.update(next);h.tick(1);
  const arrival=h.objects(object=>object.userData.kind==='presentation-card'&&object.userData.record.motion?.movementStep)[0].userData.record;
  assert.equal(arrival.backMaterial.map,h.requests.find(request=>request.url==='/custom-sleeve.png').texture);h.scene.dispose();
});

test('an unrendered chain lift cannot be acknowledged and disabling animations clears its final pose',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),at={player:0,location:4,sequence:0};h.scene.update(base);h.tick(1000);
  const next={...base,revision:1,events:[{id:1,type:'chain',number:1,at}]};h.scene.update(next);h.tick(1);
  const card=h.objects(object=>object.userData.kind==='card')[0].userData.record;assert.ok(card.activation);
  h.advanceTime(1500);assert.ok(h.scene.pendingPresentationDuration>0);h.scene.update({...next,animations_enabled:false});h.tick(1);
  assert.equal(card.activation,null);assert.equal(card.attack,null);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
});

test('a failed renderer frame releases every queued trail and hidden final pose, then resumes on the next successful frame',()=>{
  const errors=[],h=harness({onError:(error,details)=>errors.push([error,details])}),base=snapshot({animations:true});h.scene.update(base);h.tick(1000);
  const card=base.players[0].zones.hand[0],next=snapshot({hand:0,monster:true,animations:true});next.players[0].zones.monster[0].sequence=1;
  next.events=[{id:1,type:'move',from:{player:0,location:2,sequence:0},to:{player:0,location:4,sequence:0},from_position:1,to_position:1,card},
    {id:2,type:'move',from:{player:0,location:4,sequence:0},to:{player:0,location:4,sequence:1},from_position:1,to_position:1,card},
    {id:3,type:'chain',number:1,at:{player:0,location:4,sequence:1},card}];
  h.scene.update(next);h.tick(1);
  const ghost=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record,final=h.objects(object=>object.userData.kind==='card')[0].userData.record;
  assert.equal(final.group.visible,false);assert.ok(h.scene.pendingPresentationDuration>0);
  const render=h.renderer.render.bind(h.renderer),failure=new Error('transient GPU failure');h.renderer.render=()=>{throw failure;};
  assert.doesNotThrow(()=>h.tick(100));assert.equal(errors.length,1);assert.equal(errors[0][0],failure);assert.equal(errors[0][1].phase,'frame');
  assert.equal(h.frames.size,1);assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(h.scene.pendingPublicEventCount,0);
  assert.equal(ghost.group.parent,null);assert.equal(ghost.shadow.parent,null);assert.equal(final.group.visible,true);assert.equal(final.shadow.visible,true);
  assert.equal(final.motion,null);assert.ok(final.group.position.distanceTo(final.target.position)<1e-9);assert.ok(final.group.quaternion.angleTo(final.target.quaternion)<1e-7);
  h.renderer.render=render;h.tick(200);assert.equal(h.frames.size,1);assert.equal(h.scene.pendingPresentationDuration,0);
  h.scene.update({...next,events:[...next.events,{...next.events[2],id:4}]});h.tick(1);assert.ok(final.activation,'new public events animate after renderer recovery');
  h.scene.dispose();assert.equal(h.frames.size,0);
});

test('persistent frame failures notify once, tolerate a failing error callback and never leave animation-disabled input busy',()=>{
  let reports=0;const h=harness({onError:()=>{reports++;throw new Error('error UI failure');}});h.scene.update(snapshot({hand:0,animations:false}));
  h.renderer.render=()=>{throw new Error('persistent GPU failure');};
  for(let index=0;index<5;index++){assert.doesNotThrow(()=>h.tick(1000));assert.equal(h.frames.size,1);assert.equal(h.scene.pendingPresentationDuration,0);}
  assert.equal(reports,1);h.scene.dispose();assert.equal(h.frames.size,0);
});

test('a frame error callback may dispose its room without rearming an orphan renderer loop',()=>{
  let h,reports=0;h=harness({onError:()=>{reports++;h.scene.dispose();}});h.scene.update(snapshot({animations:false}));
  h.renderer.render=()=>{throw new Error('GPU failure while leaving room');};assert.doesNotThrow(()=>h.tick(1000));
  assert.equal(reports,1);assert.equal(h.frames.size,0);assert.equal(h.renderer.disposed,true);assert.equal(h.renderer.lost,1);assert.equal(h.scene.pendingPresentationDuration,0);
});

test('the shipping card-glow and attack-ribbon shaders share their live time with temporal invalidation',()=>{
  const h=harness(),base=snapshot({animations:false,prompt:{id:'glow',kind:11,actions:[{id:'activate',kind:'activate',card:{player:0,location:2,sequence:0}}]}});base.scene_id='classic';
  h.scene.update(base);h.tick(1000);
  const card=h.objects(object=>object.userData.kind==='card')[0].userData.record,shader={uniforms:{},fragmentShader:'#include <map_fragment>'};card.glow.material.onBeforeCompile(shader);
  assert.equal(shader.uniforms.nativeGlowTime,card.glow.material.userData.nativeTemporalUniforms.nativeGlowTime);assert.ok(card.glow.material.opacity>0);
  const changed=nativeTemporalChangeDetector(h.renderer.lastScene,h.scene.camera,new THREE.Scene());assert.equal(changed(),true);assert.equal(changed(),false);
  h.tick(16);assert.equal(changed(),true,'a stationary active card still has an animated glow sampler');
  h.scene.update({...base,prompt:null});h.tick(1);assert.equal(changed(),true);h.tick(16);assert.equal(changed(),false,'an unavailable zero-opacity glow allows static accumulation');h.scene.dispose();
  const attack=harness(),field=snapshot({hand:0,monster:true,animations:true});field.scene_id='classic';attack.scene.update(field);attack.tick(1000);
  attack.scene.update({...field,events:[{id:1,type:'attack',native_message:110,from:{player:0,location:4,sequence:0},to:null}]});attack.tick(1);
  const ribbons=attack.objects(object=>['attack-declaration-line','attack-declaration-glow'].includes(object.userData.kind));assert.equal(ribbons.length,2);
  for(const mesh of ribbons) {
    const compiled={uniforms:{},fragmentShader:'#include <map_fragment>'};mesh.material.onBeforeCompile(compiled);
    assert.equal(compiled.uniforms.nativeArrowTime,mesh.material.userData.nativeTemporalUniforms.nativeArrowTime);
  }
  const attackChanged=nativeTemporalChangeDetector(attack.renderer.lastScene,attack.scene.camera,new THREE.Scene());assert.equal(attackChanged(),true);assert.equal(attackChanged(),false);
  attack.tick(100);assert.equal(attackChanged(),true,'a stationary attack declaration updates its animated chevrons');attack.scene.dispose();
});

test('public chains animate their original card, preserve native numbers, and clear after resolution',()=>{
  const h=harness(),base=snapshot({monster:true,animations:true}),at={player:0,location:4,sequence:0};
  h.scene.update(base);h.tick(1000);
  const card=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='monster')[0].userData.record;
  const first={...base,chains:[{number:1,at}],events:[{id:1,type:'chain',number:1,at}]};
  h.scene.update(first);h.tick(10);
  assert.ok(card.activation);assert.equal(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1).length,0,'CHAINING lifts the card before CHAINED adds its spot');
  assert.equal(card.annotation.visible,false,'native power-point labels hide during activation');
  h.tick(1100);assert.equal(card.annotation.visible,true);
  assert.equal(h.objects(object=>object.userData.chainSpot===1).length,0);
  const chained={...first,events:[...first.events,{id:2,type:'chain_chained',native_message:71,number:1,at}]};
  h.scene.update(chained);h.tick(1);
  const marker=h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1)[0];
  const spot=h.objects(object=>object.userData.chainSpot===1)[0];
  assert.equal(marker.visible,true);assert.equal(spot.visible,true);
  h.scene.update(chained);h.tick(1);assert.equal(marker.visible,true);assert.equal(card.annotation.visible,true);
  h.scene.update({...chained,events:[...chained.events,{id:3,type:'chain_resolving',number:1,at}]});h.tick(10);h.tick(700);
  h.scene.update({...chained,chains:[],events:[...chained.events,{id:3,type:'chain_resolving',number:1,at},{id:4,type:'chain_solved',number:1,at}]});h.tick(10);
  assert.equal(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1).length,1,'CHAIN_SOLVED plays the native end segment before releasing its spot');
  h.tick(999);assert.equal(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1).length,1);
  h.tick(1);
  assert.equal(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1).length,0);h.scene.dispose();
});

test('CHAINED creates its spot at the paid hand card in the grave, never on the card replacing its old hand slot',()=>{
  for(const viewer of [0,1])for(const player of [0,1]) {
    const h=harness({playerId:viewer===0?'A':'B'}),base=snapshot({hand:0,animations:true});base.revision=1;
    const from={player,location:2,sequence:0},to={player,location:16,sequence:0},card={code:1498449,position:1,...from},neighbor={code:player===viewer?7375867:0,position:1,location:2,sequence:1};
    base.players[player].zones.hand=[{...card,code:player===viewer?card.code:0},neighbor];
    h.scene.update(base);h.tick(1000);
    const next=structuredClone(base);next.revision=2;next.players[player].zones.hand=[{...neighbor,sequence:0}];next.players[player].zones.grave=[{...card,...to}];
    next.chains=[{number:3,at:to,card:{...card,...to}}];
    next.events=[{id:1,type:'chain',number:3,at:from,card},{id:2,type:'move',from,to,from_position:1,to_position:1,card:{...card,...to}},{id:3,type:'chain_chained',native_message:71,number:3,at:to,card:{...card,...to}}];
    h.scene.update(next);h.tick(10);
    assert.equal(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===3).length,0);
    const activation=h.objects(object=>object.userData.kind==='presentation-card').map(object=>object.userData.record).find(record=>record.activation);
    assert.ok(activation,'the paid card retains its original hand activation before the MOVE');assert.equal(activation.activation.zone,'hand');
    assert.equal(activation.activation.texture,h.requests.find(request=>request.url==='/card-image/1498449?width=352').texture);
    h.tick(1100);assert.equal(h.objects(object=>object.userData.chainSpot===3).length,0,'cost movement finishes before CHAINED');
    for(let frame=0;frame<30&&!h.objects(object=>object.userData.chainSpot===3).length;frame++)h.tick(100);
    const marker=h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===3)[0],spot=h.objects(object=>object.userData.chainSpot===3)[0];
    assert.ok(marker);assert.equal(marker.visible,true);assert.equal(spot.visible,true);
    const anchor=cardPosition(player===viewer?0:1,'grave',0),expected=new THREE.Vector3(anchor[0],anchor[1]+.1,-anchor[2]);
    assert.ok(marker.position.distanceTo(expected)<1e-9);assert.ok(spot.position.distanceTo(expected.clone().add(new THREE.Vector3(0,-.05,0)))<1e-9);
    const remaining=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.player===player&&object.userData.record.zone==='hand')[0].userData.record;
    assert.equal(remaining.card.code,neighbor.code);assert.ok(marker.position.distanceTo(remaining.target.position)>10);
    h.scene.update(next);h.tick(1);assert.equal(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===3).length,1);
    h.scene.dispose();
  }
});

test('a cached fresh chain spot relocates at CHAINED, stays there during later movement, and reconnects at the live reference',()=>{
  const h=harness(),base=snapshot({monster:true,animations:true}),from={player:0,location:4,sequence:0},to={player:1,location:16,sequence:0};
  base.chains=[{number:2,at:from}];h.scene.update(base);h.tick(1000);
  const marker=h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===2)[0],spot=h.objects(object=>object.userData.chainSpot===2)[0];
  const original=marker.position.clone();
  const next={...base,chains:[{number:2,at:to}],events:[{id:1,type:'chain_chained',native_message:71,number:2,at:to}]};
  h.scene.update(next);h.tick(1);
  const anchor=cardPosition(1,'grave',0),expected=new THREE.Vector3(anchor[0],anchor[1]+.1,-anchor[2]);
  assert.ok(marker.position.distanceTo(expected)<1e-9);assert.ok(spot.position.distanceTo(expected.clone().add(new THREE.Vector3(0,-.05,0)))<1e-9);assert.ok(marker.position.distanceTo(original)>10);
  assert.equal(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===2).length,1);
  const laterAt={...to,location:32},later={...next,chains:[{number:2,at:laterAt}],events:[...next.events,{id:2,type:'move',from:to,to:laterAt,from_position:1,to_position:1},{id:3,type:'chain_resolving',number:2,at:laterAt}]};
  h.scene.update(later);h.tick(1000);
  assert.ok(marker.position.distanceTo(expected)<1e-9,'the native spot keeps the position captured when CHAINED added it');
  const resumed=harness();resumed.scene.update(later);resumed.tick(1);
  const liveAnchor=cardPosition(1,'banished',0),liveExpected=new THREE.Vector3(liveAnchor[0],liveAnchor[1]+.1,-liveAnchor[2]);
  assert.ok(resumed.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===2)[0].position.distanceTo(liveExpected)<1e-9);
  resumed.scene.dispose();h.scene.dispose();
});

test('consecutive SelectUnselect prompts remain clickable through a visible chain spot after old action filters clear',()=>{
  for(const sceneId of ['classic','light-court']) {
    const h=harness(),state=snapshot({hand:2,animations:true});state.scene_id=sceneId;state.scene_enabled=true;state.revision=16;
    const at={player:0,location:2,sequence:0};state.chains=[{number:1,at}];
    state.prompt={id:'material-16',kind:26,min:1,max:1,actions:[{id:'0',card:{...state.players[0].zones.hand[0],player:0}}]};
    h.scene.update(state);h.tick(1000);
    const record=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.sequence===0)[0].userData.record,
      marker=h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1)[0],point=h.point(marker.position.toArray()),ray=new THREE.Raycaster(),rect=h.rect;
    ray.setFromCamera(new THREE.Vector2((point.clientX-rect.left)/rect.width*2-1,1-(point.clientY-rect.top)/rect.height*2),h.scene.camera);
    const hits=ray.intersectObjects([marker,record.face],false);
    assert.ok(hits.some(hit=>hit.object===marker));assert.ok(hits.some(hit=>hit.object===record.face),'the marker overlaps the candidate at the tested point');
    h.scene.canvas.dispatch('click',point);assert.equal(h.callbacks.card.at(-1)[0].sequence,0);assert.equal(h.callbacks.card.at(-1)[1].actions[0].id,'0');
    h.scene.setSelection([],{selectableActionIds:[]});h.tick(1);assert.equal(record.actions.length,0);
    h.scene.update({...state,revision:17,prompt:{...state.prompt,id:'material-17'}});h.tick(1);
    assert.equal(record.actions[0].id,'0');h.scene.canvas.dispatch('click',point);
    assert.equal(h.callbacks.card.length,2);assert.equal(h.callbacks.card.at(-1)[1].actions[0].id,'0');assert.equal(h.scene.pendingPresentationDuration,0);
    h.scene.dispose();
  }
});

test('reconnecting during activation costs waits for CHAINED before adding a field spot',()=>{
  for(const sceneId of ['classic','light-court']) {
    const h=harness(),base=snapshot({animations:true});base.scene_id=sceneId;base.scene_enabled=true;base.revision=1;
    const from={player:0,location:2,sequence:0},to={player:0,location:16,sequence:0},card={...base.players[0].zones.hand[0],...from};
    base.chains=[{number:1,chained:false,at:from,card}];base.events=[{id:1,type:'chain',number:1,at:from,card}];
    h.scene.update(base);h.tick(1500);
    assert.equal(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1).length,0);assert.equal(h.scene.pendingPresentationDuration,0,'reconnection does not replay the earlier activation');
    const next=structuredClone(base);next.revision=2;next.players[0].zones.hand=[];next.players[0].zones.grave=[{...card,...to}];
    next.chains=[{number:1,chained:true,at:to,card:{...card,...to}}];
    next.events.push({id:2,type:'move',from,to,from_position:1,to_position:1,card:{...card,...to}},{id:3,type:'chain_chained',native_message:71,number:1,at:to,card:{...card,...to}});
    h.scene.update(next);h.tick(1);assert.equal(h.objects(object=>object.userData.chainSpot===1).length,0);
    for(let frame=0;frame<20&&!h.objects(object=>object.userData.chainSpot===1).length;frame++)h.tick(100);
    const anchor=cardPosition(0,'grave',0),expected=new THREE.Vector3(anchor[0],anchor[1]+.1,-anchor[2]);
    assert.ok(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1)[0].position.distanceTo(expected)<1e-9);
    h.scene.update(next,{seek:true});h.tick(1);assert.equal(h.objects(object=>object.userData.chainSpot===1).length,1);assert.equal(h.scene.pendingPresentationDuration,0);
    h.scene.dispose();
  }
});

test('native classic card numbers use the original dark power plate and level material anchors across face changes',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true}),card=base.players[0].zones.monster[0];
  base.scene_id='classic';base.scene_enabled=true;Object.assign(card,{type:0x800001,rank:8,level:0,materials:[1,2],base_atk:3000,base_def:2500});
  h.scene.update(base);h.tick();
  const record=h.objects(object=>object.userData.kind==='card')[0].userData.record,annotation=record.annotation,
    {power,badges}=annotation.nativeElements,bg=power.children[0];
  assert.equal(h.scene.camera.fov,30);assert.ok(!h.requests.some(request=>request.url.includes('/null')));
  assert.equal(annotation.visible,true);assert.equal(annotation.userData.text,'3000/2500');
  assert.equal(bg.material.opacity,2/3);assert.equal(bg.material.color.getHex(),0x000000);
  assert.equal(bg.geometry.parameters.width,8);assert.equal(bg.geometry.parameters.height,1.7);
  assert.equal(bg.material.map,h.requests.find(request=>request.url==='/assets/mac-duel-labels/power-point-background.png').texture);
  assert.ok(power.position.distanceTo(new THREE.Vector3(0,.2,4.7))<1e-9);
  assert.ok(badges.level.group.position.distanceTo(new THREE.Vector3(2.3,.2,2.8))<1e-9);
  assert.ok(badges.materials.group.position.distanceTo(new THREE.Vector3(-2,.2,2.8))<1e-9);
  assert.equal(badges.level.group.visible,true);assert.equal(badges.materials.group.visible,true);
  let disposed=0;annotation.traverse(object=>object.geometry?.addEventListener('dispose',()=>disposed++));
  h.scene.update({...base,players:base.players.map((player,index)=>index?player:{...player,zones:{...player.zones,monster:[{...card,position:8}]}})});h.tick();
  assert.equal(annotation.visible,false,'set cards reveal no battle numbers');
  h.scene.dispose();assert.equal(disposed,8,'all private number and counter geometries are disposed exactly once');
});

test('native activation rises without frame accumulation, enlarges spell cards above the black field and restores them',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),at={player:0,location:8,sequence:0};
  base.presentation={effect:false,chain:false};base.players[0].zones.spell=[{code:83764718,position:1,location:8,sequence:0}];
  h.scene.update(base);h.tick(1000);
  const card=h.objects(object=>object.userData.kind==='card')[0].userData.record,ground=card.target.position.y;
  h.scene.update({...base,events:[{id:1,type:'chain',number:1,at},{id:2,type:'chain_chained',native_message:71,number:1,at}]});h.tick(0);
  h.tick(50);assert.ok(Math.abs(card.group.position.y-(ground+8.75))<1e-9);assert.equal(card.group.scale.x,.975);assert.equal(card.annotation.visible,false);
  h.tick(50);assert.equal(card.group.position.y,ground+10);assert.equal(card.group.scale.x,1);
  h.tick(50);const backdrop=h.objects(object=>object.userData.kind==='activation-backdrop')[0];assert.equal(backdrop.visible,true);assert.equal(backdrop.material.opacity,.75);
  assert.equal(card.face.renderOrder,1001);assert.equal(card.material.depthTest,false);
  h.tick(300);assert.equal(card.group.position.y,ground+11);
  h.tick(100);assert.equal(card.activation,null);assert.equal(card.group.position.y,ground);assert.equal(card.group.scale.x,.8);assert.equal(card.material.depthTest,true);assert.equal(card.material.transparent,false);assert.equal(backdrop.visible,false);
  assert.equal(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1).length,1,'native chain/effect preferences retain field spots and activation');h.scene.dispose();
});

test('hand activation straightens the native fan and local depth before returning every card to its hand anchor',()=>{
  const h=harness(),base=snapshot({hand:5,animations:true}),at={player:0,location:2,sequence:4};h.scene.update(base);h.tick(1000);
  const card=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.sequence===4)[0].userData.record;
  h.scene.update({...base,events:[{id:1,type:'chain',number:1,at}]});h.tick(0);h.tick(100);
  const plane=new THREE.Quaternion().setFromEuler(new THREE.Euler(20*Math.PI/180,0,0,'YXZ')),
    pose=cardPose(0,'hand',4,5,{appealed:true}),anchor=new THREE.Vector3(...pose.position).sub(new THREE.Vector3(0,2,-3).applyQuaternion(plane)),
    expected=anchor.add(new THREE.Vector3(0,1,-5).applyQuaternion(plane));
  assert.ok(card.group.position.distanceTo(expected)<1e-9);assert.ok(card.group.quaternion.angleTo(plane)<1e-7);assert.equal(card.group.scale.x,1.1);
  h.tick(350);h.tick(100);assert.equal(card.activation,null);assert.ok(card.group.position.distanceTo(card.target.position)<1e-9);assert.ok(card.group.quaternion.angleTo(card.target.quaternion)<1e-7);h.scene.dispose();
});

test('negated grave activations use a temporary public model for half a second and reset grayscale on seeks',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),at={player:1,location:16,sequence:0},card={code:14558127,position:1,...at};
  base.players[1].zones.grave=[card];h.scene.update(base);h.tick(1000);
  h.scene.update({...base,events:[{id:1,type:'chain_negated',number:1,at,card}]});h.tick(1);h.tick(100);
  const shown=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
  assert.equal(shown.transientActivation,true);assert.equal(shown.activation.duration,500);assert.equal(shown.monochrome.value,1);assert.equal(shown.actions.length,0);
  h.tick(250);assert.ok(shown.activation);assert.equal(shown.group.position.y,shown.target.position.y);
  h.tick(150);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);assert.equal(shown.monochrome.value,0);
  h.scene.update({...base,events:[{id:2,type:'chain_negated',number:1,at,card}]});h.tick(1);h.tick(100);h.scene.update(base,{seek:true});h.tick(1);
  assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);assert.equal(h.objects(object=>object.userData.kind==='activation-backdrop')[0].visible,false);h.scene.dispose();
});

test('high-level summon landing bounces nearby field cards without accumulating displacement or moving the summoned card',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),at={player:0,location:4,sequence:0};
  base.players[0].zones.monster[0].level=8;base.players[0].zones.monster.push({...base.players[0].zones.monster[0],sequence:1,level:4});
  h.scene.update(base);h.tick(1000);
  const source=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.sequence===0)[0].userData.record,
    near=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.sequence===1)[0].userData.record;
  h.scene.update({...base,events:[{id:1,type:'summon',kind:'normal',at,card:base.players[0].zones.monster[0]}]});h.tick(1);
  assert.equal(source.landingBounce,undefined);assert.equal(near.landingBounce.level,2);
  h.tick(200);assert.ok(Math.abs(near.group.position.y-near.target.position.y-5)<1e-9);assert.equal(source.group.position.y,source.target.position.y);
  h.tick(200);assert.ok(Math.abs(near.group.position.y-near.target.position.y)<1e-9);
  h.tick(100);assert.ok(Math.abs(near.group.position.y-near.target.position.y-3.5)<1e-9);
  h.tick(500);assert.equal(near.landingBounce,null);assert.ok(near.group.position.distanceTo(near.target.position)<1e-9);assert.ok(near.group.quaternion.angleTo(near.target.quaternion)<1e-7);h.scene.dispose();
});

test('private confirm cards reveal only their timed recipient models and restore hidden hand artwork after1000ms',()=>{
  const revealed=[],h=harness({onConfirmCard:(entry,event)=>revealed.push([entry,event])}),base=snapshot({hand:0,animations:true}),handAt={player:1,location:2,sequence:0},graveAt={player:0,location:16,sequence:0};
  base.players[1].zones.hand=[{code:0,position:8,...handAt}];base.players[0].zones.grave=[{code:14558127,position:1,...graveAt}];h.scene.update(base);h.tick(1000);
  const hidden=h.objects(object=>object.userData.kind==='card')[0].userData.record,back=hidden.material.map;
  const event={id:1,type:'confirm',native_message:31,player:0,count:2,list_only:false,cards:[{at:handAt,card:{code:89631139,...handAt},index:0},{at:graveAt,card:{code:14558127,...graveAt},index:1}]};
  h.scene.update({...base,events:[event]});h.tick(1);h.tick(100);
  assert.equal(hidden.card.code,0);assert.equal(hidden.confirmation.started,true);assert.notEqual(hidden.material.map,back);assert.equal(revealed.length,1);
  const grave=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;assert.equal(grave.group.visible,false);assert.equal(grave.shadow.visible,false,'the whole delayed native model stays hidden before its reveal');
  h.tick(900);assert.equal(hidden.confirmation,null);assert.equal(hidden.material.map,back);assert.equal(revealed.length,2);
  h.tick(100);assert.equal(grave.group.position.y,grave.target.position.y+2);assert.equal(grave.group.position.z,grave.target.position.z);assert.equal(grave.shadow.visible,true);
  h.tick(900);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);assert.equal(h.scene.pendingPresentationDuration,0);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='confirm').length,2);h.scene.dispose();
});

test('pending pile confirmations have no contact shadow during pause and release their resources after seek or room disposal',()=>{
  let now=0;const clock={paused:false,speed:1,now:()=>now},h=harness({presentationClock:clock}),base=snapshot({hand:0,animations:true});
  const cards=Array.from({length:2},(_,index)=>{const at={player:0,location:16,sequence:index};return {at,card:{code:index?14558127:89631139,position:1,...at},index};});
  base.players[0].zones.grave=cards.map(entry=>entry.card);h.scene.update(base);h.tick(1);
  const event={id:1,type:'confirm',native_message:31,player:0,count:2,list_only:false,cards};h.scene.update({...base,events:[event]});now=1;h.tick(1);
  const records=h.objects(object=>object.userData.kind==='presentation-card').map(object=>object.userData.record),pending=records.find(record=>record.card.sequence===1);
  assert.equal(records.length,2);assert.equal(pending.group.visible,false);assert.equal(pending.shadow.visible,false);
  clock.paused=true;now=500;h.tick(4999);assert.equal(pending.group.visible,false);assert.equal(pending.shadow.visible,false);
  clock.paused=false;now=1100;h.tick(600);assert.equal(pending.group.visible,true);assert.equal(pending.shadow.visible,true);
  h.scene.update(base,{seek:true});h.tick(1);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
  assert.ok(records.every(record=>!record.group.parent&&!record.shadow.parent));
  h.scene.update({...base,events:[{...event,id:2}]});now=1200;h.tick(100);
  const disposed=h.objects(object=>object.userData.kind==='presentation-card').map(object=>object.userData.record);assert.equal(disposed.length,2);
  let released=0;for(const record of disposed)record.shadow.material.addEventListener('dispose',()=>released++);
  h.scene.dispose();assert.equal(released,2);assert.equal(h.frames.size,0);assert.equal(h.scene.pendingPresentationDuration,0);
});

test('nonrecipient confirm descriptors keep the same count boundary without requesting disclosed card textures',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true});h.scene.update(base);h.tick(1000);const requests=h.requests.length;
  h.scene.update({...base,events:[{id:1,type:'confirm',native_message:31,player:1,count:2,list_only:false,cards:[]}]});h.tick(1);h.tick(1000);
  assert.equal(h.requests.length,requests);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);assert.ok(h.scene.pendingPresentationDuration>0);
  h.tick(1000);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
});

test('confirming a defence-position monster clears its native Turn rotation while shown and restores defence afterwards',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),at={player:0,location:4,sequence:0};base.players[0].zones.monster[0].position=4;
  h.scene.update(base);h.tick(1000);const card=h.objects(object=>object.userData.kind==='card')[0].userData.record;
  h.scene.update({...base,events:[{id:1,type:'confirm',player:0,count:1,cards:[{at,card:{...card.card},index:0}]}]});h.tick(1);h.tick(100);
  assert.ok(card.group.quaternion.angleTo(new THREE.Quaternion())<1e-7);h.tick(900);
  assert.equal(card.confirmation,null);assert.ok(card.group.quaternion.angleTo(card.target.quaternion)<1e-7);h.scene.dispose();
});

test('large confirm lists freeze the public queue and later card movement until the recipient closes them',()=>{
  let busy=false;const shown=[],canceled=[],h=harness({onConfirmCards:event=>{shown.push(event);busy=true;},isConfirmCardsBusy:()=>busy,onConfirmCardsCanceled:event=>canceled.push(event)}),base=snapshot({animations:true});
  h.scene.update(base);h.tick(1000);
  const at={player:0,location:2,sequence:0},card={...base.players[0].zones.hand[0],...at},next=snapshot({hand:0,monster:true,animations:true});
  next.players[0].zones.monster[0].sequence=2;
  const confirm={id:1,type:'confirm',native_message:31,player:0,count:4,list_only:true,cards:Array.from({length:4},(_,index)=>({at: {...at,sequence:index},card:{...card,sequence:index},index}))};
  next.events=[confirm,{id:2,type:'move',from:at,to:{player:0,location:4,sequence:2},from_position:1,to_position:1,card}];
  h.scene.update(next);h.tick(1);assert.equal(shown.length,1);
  const ghost=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record,position=ghost.group.position.clone();
  h.tick(5000);assert.ok(ghost.group.position.distanceTo(position)<1e-9);assert.ok(h.scene.pendingPresentationDuration>0);assert.equal(shown.length,1);
  busy=false;h.tick(1);h.tick(600);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);assert.equal(h.scene.pendingPresentationDuration,0);
  const nextConfirm={...next,events:[...next.events,{...confirm,id:3}]};h.scene.update(nextConfirm);h.tick(1);assert.equal(shown.length,2);
  h.scene.update(base,{seek:true});h.tick(1);assert.equal(canceled.length,1);assert.equal(canceled[0].id,3);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
});

test('Watch and Replay confirm more than three cards as timed animations without opening the live Duel list',()=>{
  for(const condition of ['Watch','Replay']) {
    const lists=[],h=harness({condition,onConfirmCards:event=>lists.push(event),isConfirmCardsBusy:()=>true}),base=snapshot({hand:4,animations:true});h.scene.update(base);h.tick(1000);
    const cards=base.players[0].zones.hand.map((card,index)=>({at:{player:0,location:2,sequence:index},card:{...card,player:0},index}));
    h.scene.update({...base,events:[{id:1,type:'confirm',player:0,count:4,list_only:true,cards}]});h.tick(1);h.tick(100);
    assert.equal(lists.length,0);assert.equal(h.callbacks.sound.filter(([name])=>name==='confirm').length,1);
    h.tick(3000);assert.equal(h.callbacks.sound.filter(([name])=>name==='confirm').length,2,'a frame jump reveals the current fourth card once rather than replaying expired sound');
    assert.ok(h.scene.pendingPresentationDuration>0);h.tick(900);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
  }
});

test('a confirmed deck move uses only its exact final owner-hand record for the travelling face while the opponent hand stays concealed',()=>{
  for(const player of [0,1]) {
    const h=harness(),base=snapshot({hand:1,animations:true}),code=14558127;
    base.players[1].zones.hand=[{code:0,position:8,location:2,sequence:0}];h.scene.update(base);h.tick(1000);
    const from={player,location:1,sequence:7},to={player,location:2,sequence:1},candidates=[89631139,code,74677422].map((candidate,index)=>{
      const at={player,location:1,sequence:[8,7,9][index]};return {at,card:{code:candidate,position:1,...at},index};
    }),next={...base,revision:1,players:base.players.map(value=>({...value,zones:{...value.zones}})),events:[
      {id:1,type:'confirm',native_message:31,player,count:3,list_only:false,cards:candidates},
      {id:2,type:'move',from,to,from_position:8,to_position:1},
    ]};
    next.players[player].zones.deck=Array.from({length:39},()=>({code:0}));
    next.players[player].zones.hand=[...base.players[player].zones.hand,{code:player===0?code:0,position:1,location:2,sequence:1}];
    h.scene.update(next);h.tick(1);
    const ghost=h.objects(object=>object.userData.kind==='presentation-card').map(object=>object.userData.record).find(record=>record.motion?.movementStep),step=ghost.motion.movementStep;
    assert.equal(step.fromCard.code,0,'a deck source does not gain an ordinary visible code');assert.equal(step.toCard.code,player===0?code:0);
    assert.equal(ghost.finalRecord.card.sequence,1,'engine slot transitions identify the selected instance without guessing from candidate codes');
    h.tick(3200);h.tick(100);
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,1,'only the selected MOVE remains after the three independent confirmations');
    assert.equal(ghost.zone,'hand');assert.equal(ghost.card.code,player===0?code:0);assert.equal(ghost.material.map,player===0?h.requests.find(request=>request.url===`/card-image/${code}?width=352`).texture:ghost.backMaterial.map);
    const untouched=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.player===player&&object.userData.record.card.sequence===0)[0].userData.record;
    assert.equal(untouched.card.code,player===0?89631139:0);assert.equal(untouched.group.visible,true);
    h.tick(400);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
  }
});

test('a final movement step finishes before its chain begins and CHAINED retains the native field spot across settings updates',()=>{
  const h=harness(),base=snapshot({animations:true});base.presentation={effect:false,chain:false};h.scene.update(base);h.tick(1000);
  const at={player:0,location:4,sequence:2},card={...base.players[0].zones.hand[0],...at},next=snapshot({hand:0,monster:true,animations:true});next.presentation=base.presentation;next.players[0].zones.monster[0]=card;
  next.events=[{id:1,type:'move',from:{player:0,location:2,sequence:0},to:at,from_position:1,to_position:1,card},{id:2,type:'chain',native_message:70,number:1,at,card},{id:3,type:'chain_chained',native_message:71,number:1,at,card}];
  h.scene.update(next);h.tick(100);const moved=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='monster')[0].userData.record;
  assert.equal(moved.activation,undefined);h.tick(500);assert.ok(moved.activation);assert.ok(Math.abs(moved.group.position.x-moved.target.position.x)<1e-9);
  h.tick(1100);h.tick(1);const spot=h.objects(object=>object.userData.chainSpot===1)[0];assert.equal(spot.visible,true);
  assert.equal(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1)[0].visible,true);
  h.scene.update(next);h.tick(1);assert.equal(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1).length,1);h.scene.dispose();
});

test('a publicly moved field card travels to its grave pile as a non-actionable ghost before being released',()=>{
  const h=harness(),base=snapshot({monster:true,animations:true});h.scene.update(base);h.tick(1000);
  const next=snapshot({monster:false,animations:true});next.players[0].zones.grave=[{...base.players[0].zones.monster[0],location:16}];
  next.events=[{id:1,type:'move',from:{player:0,location:4,sequence:0},to:{player:0,location:16,sequence:0},from_position:1,to_position:1}];
  h.scene.update(next);h.tick(20);
  const ghost=h.objects(object=>object.userData.kind==='presentation-card')[0];assert.ok(ghost);assert.equal(ghost.userData.record.actions.length,0);
  h.tick(900);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);h.scene.dispose();
});

test('a position reveal completes on its native field instance before the same batch sends it to the grave',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),at={player:1,location:4,sequence:0};
  base.players[1].zones.monster=[{code:0,position:8,...at}];h.scene.update(base);h.tick(1000);
  const card={code:89631139,name:'青眼白龙',position:4,...at},next=snapshot({hand:0,animations:true});
  next.players[1].zones.grave=[{...card,location:16,position:1}];
  next.events=[{id:1,type:'position',at,from_position:8,position:4,card},
    {id:2,type:'move',from:at,to:{...at,location:16},from_position:4,to_position:1,card}];
  h.scene.update(next);h.tick(50);
  const record=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
  assert.equal(record.motion.movementStep.event.type,'position');assert.equal(record.motion.duration,200);
  assert.equal(record.card.position,8);assert.equal(record.zone,'monster');
  h.tick(100);assert.equal(record.card.code,card.code);assert.equal(record.card.position,4);assert.equal(record.zone,'monster');
  h.tick(349);assert.equal(record.motion.movementStep.event.type,'position','the native face-up position cue waits another300ms');
  h.tick(2);assert.equal(record.motion.movementStep.event.type,'move');
  h.tick(1000);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);assert.equal(h.scene.pendingPresentationDuration,0);
  h.scene.dispose();
});

test('a batched flip followed by concealment reveals the public middle position and restores the hidden final card',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),at={player:1,location:4,sequence:0},hidden={code:0,position:8,...at};
  base.players[1].zones.monster=[hidden];h.scene.update(base);h.tick(1000);
  const card={code:89631139,...at},next={...base,revision:2,events:[
    {id:1,type:'position',at,from_position:8,position:1,card},
    {id:2,type:'position',at,from_position:1,position:8,card}]};
  h.scene.update(next);h.tick(150);
  const ghost=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
  assert.equal(ghost.card.code,card.code);assert.equal(ghost.card.position,1);
  h.tick(451);assert.equal(ghost.card.position,8);assert.equal(ghost.motion.movementStep.event.id,2);
  h.tick(150);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
  const final=h.objects(object=>object.userData.kind==='card')[0].userData.record;
  assert.equal(final.card.code,0);assert.equal(final.card.position,8);assert.equal(h.scene.pendingPresentationDuration,0);
  h.scene.dispose();
});

test('one public engine batch preserves hand to field to grave movement instead of skipping the temporary monster',()=>{
  const h=harness(),base=snapshot({animations:true});h.scene.update(base);h.tick(1000);
  const card={...base.players[0].zones.hand[0]},next=snapshot({hand:0,animations:true});
  next.players[0].zones.grave=[{...card,location:16}];
  next.events=[
    {id:1,type:'move',from:{player:0,location:2,sequence:0},to:{player:0,location:4,sequence:2},from_position:1,to_position:1,card:{...card,location:4,sequence:2}},
    {id:2,type:'move',from:{player:0,location:4,sequence:2},to:{player:0,location:16,sequence:0},from_position:1,to_position:1,card:{...card,location:16}},
  ];
  h.scene.update(next);h.tick(100);
  let ghosts=h.objects(object=>object.userData.kind==='presentation-card');assert.equal(ghosts.length,1);
  const record=ghosts[0].userData.record,start=record.motion.start;
  assert.equal(record.motion.duration,600);assert.equal(record.motion.movementStep.toZone,'monster');assert.equal(record.movementSteps.length,1);
  assert.ok(h.scene.pendingPresentationDuration>=690);
  h.scene.update(next);h.tick(50);assert.equal(record.motion.start,start);assert.equal(record.movementSteps.length,1);
  h.tick(500);assert.equal(record.motion.movementStep.fromZone,'monster');assert.equal(record.motion.movementStep.toZone,'grave');
  assert.ok(record.motion.from.distanceTo(new THREE.Vector3(...cardPose(0,'monster',2).position))<.001);
  h.tick(1000);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);assert.equal(h.scene.pendingPresentationDuration,0);
  h.scene.dispose();
});

test('consecutive hand moves use the native sequence after the earlier removal and retain the untouched original hand card',()=>{
  const h=harness(),base=snapshot({hand:3,animations:true}),codes=[89631139,46986414,74677422];
  base.players[0].zones.hand.forEach((card,index)=>{card.code=codes[index];});h.scene.update(base);h.tick(1000);
  const original=h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record),first=original.find(record=>record.card.code===codes[0]),untouched=original.find(record=>record.card.code===codes[1]);
  const next=snapshot({hand:0,animations:true});next.players[0].zones.hand=[{...base.players[0].zones.hand[1],sequence:0}];
  next.players[0].zones.monster=[{...base.players[0].zones.hand[0],location:4,sequence:0}];next.players[0].zones.grave=[{...base.players[0].zones.hand[2],location:16,sequence:0}];
  next.events=[
    {id:1,type:'move',from:{player:0,location:2,sequence:0},to:{player:0,location:4,sequence:0},from_position:1,to_position:1,card:{code:codes[0]}},
    {id:2,type:'move',from:{player:0,location:2,sequence:1},to:{player:0,location:4,sequence:2},from_position:1,to_position:1,card:{code:codes[2]}},
    {id:3,type:'move',from:{player:0,location:4,sequence:2},to:{player:0,location:16,sequence:0},from_position:1,to_position:1,card:{code:codes[2]}},
  ];
  h.scene.update(next);h.tick(1);
  const hand=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand')[0].userData.record;
  const monster=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='monster')[0].userData.record;
  const ghost=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
  assert.equal(hand,untouched);assert.equal(monster,first);assert.equal(ghost.card.code,codes[2]);assert.equal(ghost.motion.movementStep.fromCard.sequence,1);
  h.tick(2200);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
});

test('moving a public overlay material to the grave never takes or recreates the host monster record',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true});h.scene.update(base);h.tick(1000);
  const host=h.objects(object=>object.userData.kind==='card')[0].userData.record,next={...base,revision:1,players:base.players.map(player=>({...player,zones:{...player.zones}})),events:[{id:1,type:'move',from:{player:0,location:4,sequence:0},to:{player:0,location:16,sequence:0},from_overlay:true,to_overlay:false,from_position:0,to_position:1,card:{code:74677422}}]};
  next.players[0].zones.grave=[{code:74677422,location:16,position:1,sequence:0}];
  h.scene.update(next);h.tick(1);const shown=h.objects(object=>object.userData.kind==='card')[0].userData.record;
  assert.equal(shown,host);assert.equal(shown.card.code,89631139);assert.equal(shown.motion,null);
  const material=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
  assert.notEqual(material,host);assert.equal(material.card.code,74677422);assert.equal(material.motion.movementStep.fromCard.location,0x84);
  assert.equal(h.scene.pendingPresentationDuration,899,'ordinary detach waits for travel and the grave timeline');
  h.tick(899);assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);h.scene.dispose();
});

test('a hidden opponent batch reveals only its public destination and a replay seek cancels every intermediate ghost',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true});base.players[1].zones.hand=[{code:0,position:8,location:2,sequence:0}];
  h.scene.update(base);h.tick(1000);
  const card={code:89631139,name:'青眼白龙',position:1,player:1,location:4,sequence:0},next=snapshot({hand:0,animations:true});
  next.players[1].zones.grave=[{...card,location:16}];
  next.events=[
    {id:1,type:'move',from:{player:1,location:2,sequence:0},to:{player:1,location:4,sequence:0},from_position:8,to_position:1,card},
    {id:2,type:'move',from:{player:1,location:4,sequence:0},to:{player:1,location:16,sequence:0},from_position:1,to_position:1,card:{...card,location:16}},
  ];
  h.scene.update(next);h.tick(10);
  const record=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
  assert.equal(record.card.code,0);assert.equal(record.actions.length,0);assert.equal(h.requests.some(request=>request.url==='/card-image/0'),false);
  h.tick(320);assert.equal(record.card.code,89631139);assert.equal(record.zone,'monster');
  h.scene.update(next,{seek:true});h.tick(10);
  assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);assert.equal(h.scene.pendingPresentationDuration,0);
  h.scene.dispose();
});

test('later engine snapshots extend the current card trail and restore its authoritative final card after playback',()=>{
  const h=harness(),base=snapshot({animations:true});h.scene.update(base);h.tick(1000);
  const card={...base.players[0].zones.hand[0]},first=snapshot({hand:0,monster:true,animations:true});
  first.players[0].zones.monster[0].sequence=1;
  first.events=[
    {id:1,type:'move',from:{player:0,location:2,sequence:0},to:{player:0,location:4,sequence:0},from_position:1,to_position:1,card},
    {id:2,type:'move',from:{player:0,location:4,sequence:0},to:{player:0,location:4,sequence:1},from_position:1,to_position:1,card},
  ];
  h.scene.update(first);h.tick(100);
  const ghost=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
  const final=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='monster')[0].userData.record;
  assert.equal(final.group.visible,false);
  const second={...first,players:first.players.map(player=>({...player,zones:{...player.zones}})),events:[...first.events,{id:3,type:'move',from:{player:0,location:4,sequence:1},to:{player:0,location:4,sequence:3},from_position:1,to_position:1,card}]};
  second.players[0].zones.monster=[{...card,location:4,sequence:3}];
  h.scene.update(second);h.tick(100);
  assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,1);assert.equal(ghost.movementSteps.length,2);
  h.tick(1200);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
  const restored=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='monster')[0].userData.record;
  assert.equal(restored.card.sequence,3);assert.equal(restored.group.visible,true);assert.equal(restored.presentationHidden,null);assert.equal(h.scene.pendingPresentationDuration,0);
  h.scene.dispose();
});

test('a batch keeps the original temporary monster on its field for native chain activation before the later grave move',()=>{
  const h=harness(),base=snapshot({animations:true});h.scene.update(base);h.tick(1000);
  const card={...base.players[0].zones.hand[0],player:0,location:4,sequence:2},at={player:0,location:4,sequence:2},next=snapshot({hand:0,animations:true});
  next.players[0].zones.grave=[{...card,location:16,sequence:0}];
  next.events=[
    {id:1,type:'move',from:{player:0,location:2,sequence:0},to:at,from_position:1,to_position:1,card},
    {id:2,type:'chain',number:1,at,card},
    {id:3,type:'chain_solved',number:1,at},
    {id:4,type:'move',from:at,to:{player:0,location:16,sequence:0},from_position:1,to_position:1,card:{...card,location:16,sequence:0}},
  ];
  h.scene.update(next);h.tick(100);
  const record=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
  assert.equal(record.motion.hold,550);assert.equal(record.activation,undefined);
  h.tick(500);assert.ok(record.activation);assert.equal(record.motion.movementStep.toZone,'monster');
  assert.equal(record.card.code,89631139);assert.equal(record.target.position.x,cardPose(0,'monster',2).position[0]);
  h.tick(499);assert.equal(record.motion.movementStep.toZone,'monster');
  h.tick(51);assert.equal(record.motion.movementStep.toZone,'grave');
  assert.equal(h.objects(object=>object.userData.kind==='native-chain-digit'&&object.userData.chainNumber===1).length,0);
  h.tick(1100);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);assert.equal(h.scene.pendingPresentationDuration,0);
  h.scene.dispose();
});

test('a single later battle move preserves the original attack or target card at its field anchor until attack and damage finish',()=>{
  for(const movingSide of [0,1]) {
    const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),from={player:0,location:4,sequence:0},to={player:1,location:4,sequence:2};
    base.players[0].lp=8000;base.players[1].lp=8000;base.players[1].zones.monster=[{...base.players[0].zones.monster[0],atk:movingSide===0?4000:1500,sequence:2}];
    h.scene.update(base);h.tick(1000);
    const next={...base,revision:1,players:base.players.map(player=>({...player,zones:{...player.zones}}))},at=movingSide===0?from:to,card={...base.players[movingSide].zones.monster[0],player:movingSide};
    next.players[movingSide].zones.monster=[];next.players[movingSide].zones.grave=[{...card,location:16,sequence:0}];next.players[movingSide].lp=7000;
    next.events=[{id:1,type:'attack',from,to},{id:2,type:'damage',player:movingSide,value:1000,resulting_lp:7000},{id:3,type:'move',from:at,to:{player:movingSide,location:16,sequence:0},from_position:1,to_position:1,card:{...card,location:16,sequence:0}}];
    h.scene.update(next);h.tick(1);
    const ghost=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
    const attacking=movingSide===0?ghost:h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.player===0)[0].userData.record;
    assert.equal(ghost.motion.start,2750);assert.equal(ghost.motion.duration,400);assert.ok(attacking.attack.high);assert.equal(attacking.group.position.x,cardPose(0,'monster',0).position[0]);
    h.tick(1250);assert.equal(ghost.zone,'monster');assert.ok(ghost.motion.start>2251);assert.equal(attacking.attack,null);
    h.tick(500);assert.equal(ghost.motion.movementStep.fromZone,'monster');h.tick(1000);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
  }
});

test('native LP digits preserve each damage and recovery target with the delayed OutQuad count and absolute-player callbacks',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true});base.players[0].lp=8000;base.players[1].lp=4000;
  h.scene.update(base);h.tick(1000);assert.deepEqual(Array.from(h.scene.presentedLifePoints),[8000,4000]);
  const next={...base,players:base.players.map(p=>({...p})),events:[{id:1,type:'damage',player:0,value:1000,resulting_lp:7000},{id:2,type:'recover',player:0,value:500,resulting_lp:7500}]};next.players[0].lp=7500;
  h.scene.update(next);assert.equal(h.scene.presentedLifePoints[0],8000);
  h.tick(1);
  const popup=h.host.children.find(element=>element.className==='native-life-point-delta');assert.ok(popup);assert.equal(popup.textContent,'-1000');
  assert.equal(h.objects(object=>object.userData.presentationEventId===1).length,0,'the DOM popup replaces the old duplicated world-space LP text');
  assert.ok(h.callbacks.sound.some(([name,event])=>name==='cost'&&event.id===1));assert.equal(h.callbacks.sound.some(([name])=>name==='damage'),false);
  h.tick(500);h.tick(600);assert.equal(h.scene.presentedLifePoints[0],8000);assert.equal(popup.parent,null);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='damage').length,1);assert.equal(h.callbacks.sound.some(([name])=>name==='recover'),false);
  h.tick(300);assert.equal(h.scene.presentedLifePoints[0],7562);h.scene.update(next);
  h.tick(200);assert.equal(h.scene.presentedLifePoints[0],7000,'later recovery starts from the engine intermediate LP, not the already animated number');
  assert.equal(h.callbacks.sound.filter(([name])=>name==='recover').length,1);
  h.tick(600);assert.equal(h.scene.presentedLifePoints[0],7375);assert.equal(h.scene.presentedLifePoints[1],4000);
  assert.ok(h.callbacks.life.some(([values])=>values[0]===7375&&values[1]===4000));
  assert.equal(h.scene.pendingPresentationDuration,0,'native input advances after its 500ms message wait while LP counting continues');
  assert.ok(h.scene.pendingLifePointDuration>0);
  h.tick(600);assert.equal(h.scene.presentedLifePoints[0],7500);assert.equal(h.scene.pendingLifePointDuration,0);
  h.scene.update(next,{seek:true});h.tick(1);assert.equal(h.scene.presentedLifePoints[0],7500);assert.equal(h.scene.pendingLifePointDuration,0);
  h.scene.dispose();
});

test('LP reload and disabled animation use the native normalized final value without replaying old changes',()=>{
  const h=harness(),state=snapshot({animations:false});state.players[0].lp=100000000;state.players[1].lp=-1;
  state.events=[{id:1,type:'damage',player:0,value:1000,resulting_lp:100000000}];
  h.scene.update(state);h.tick(1);assert.deepEqual(Array.from(h.scene.presentedLifePoints),[99999999,0]);assert.equal(h.scene.pendingLifePointDuration,0);
  h.scene.dispose();
});

function cardBounds(record, camera, viewport) {
  record.face.updateWorldMatrix(true, false);
  const vertices = record.face.geometry.attributes.position,
    points = [];
  for (let i = 0; i < vertices.count; i++) {
    const p = new THREE.Vector3()
      .fromBufferAttribute(vertices, i)
      .applyMatrix4(record.face.matrixWorld)
      .project(camera);
    points.push({
      x: ((p.x + 1) * viewport.width) / 2,
      y: ((1 - p.y) * viewport.height) / 2,
    });
  }
  return {
    left: Math.min(...points.map((p) => p.x)),
    right: Math.max(...points.map((p) => p.x)),
    top: Math.min(...points.map((p) => p.y)),
    bottom: Math.max(...points.map((p) => p.y)),
  };
}

function accessiblePoint(h, record, faces, excluded = []) {
  const v = measureDuelViewport(h.host),
    r = cardBounds(record, h.scene.camera, v),
    ray = new THREE.Raycaster();
  for (
    let y = Math.max(1, r.top + 2);
    y < Math.min(v.height - 1, r.bottom);
    y += 4
  )
    for (
      let x = Math.max(1, r.left + 2);
      x < Math.min(v.width - 1, r.right);
      x += 4
    ) {
      if (
        excluded.some(
          (o) => x >= o.left && x <= o.right && y >= o.top && y <= o.bottom,
        )
      )
        continue;
      ray.setFromCamera(
        new THREE.Vector2((x / v.width) * 2 - 1, 1 - (y / v.height) * 2),
        h.scene.camera,
      );
      if (resolveSceneHit(ray.intersectObjects(faces, false)) === record.face)
        return {
          clientX: v.left + x * v.scaleX,
          clientY: v.top + y * v.scaleY,
        };
    }
  return null;
}

test("visible hand polygons and distinct card hit targets survive aspect, density and CSS scale changes", () => {
  const cases = [
    {
      name: "native wide",
      width: 1280,
      height: 720,
      rect: { width: 1280, height: 720 },
      dpr: 1,
    },
    {
      name: "reported high DPI",
      width: 1280,
      height: 803,
      rect: { width: 2056, height: 1290 },
      dpr: 2,
    },
    {
      name: "four by three",
      width: 1280,
      height: 960,
      rect: { width: 1280, height: 960 },
      dpr: 2,
    },
    {
      name: "portrait",
      width: 720,
      height: 1280,
      rect: { width: 540, height: 960 },
      dpr: 2,
    },
    {
      name: "ultrawide",
      width: 1920,
      height: 720,
      rect: { width: 1440, height: 540 },
      dpr: 1,
    },
  ];
  for (const c of cases) {
    const h = harness(c);
    h.scene.update(snapshot({ hand: 10 }));
    h.tick();
    const hands = h
      .objects(
        (o) => o.userData.kind === "card" && o.userData.record.zone === "hand",
      )
      .map((o) => o.userData.record);
    const v = measureDuelViewport(h.host),
      faces = hands.map((r) => r.face);
    assert.equal(h.renderer.pixelRatio, c.dpr);
    assert.deepEqual(h.renderer.size, {
      width: c.rect.width,
      height: c.rect.height,
    });
    assert.ok(
      Math.abs(h.scene.camera.aspect - c.rect.width / c.rect.height) < 1e-10,
    );
    for (const record of hands) {
      const bounds = cardBounds(record, h.scene.camera, v);
      assert.ok(
        bounds.left >= 11.9 && bounds.right <= v.width - 11.9,
        `${c.name}: card ${record.card.sequence} horizontal bounds ${JSON.stringify(bounds)}`,
      );
      assert.ok(
        bounds.top >= 0 && (h.scene.camera.aspect >= 1.4 ? bounds.top < v.height : bounds.bottom <= v.height),
        `${c.name}: card ${record.card.sequence} vertical bounds ${JSON.stringify(bounds)}`,
      );
      const point = accessiblePoint(h, record, faces);
      assert.ok(
        point,
        `${c.name}: card ${record.card.sequence} has an exposed clickable area`,
      );
      h.scene.canvas.dispatch("click", point);
      assert.equal(
        h.callbacks.card.at(-1)[0].sequence,
        record.card.sequence,
        `${c.name}: projected pointer selects the exact card`,
      );
      assert.equal(h.callbacks.card.at(-1)[2].width, c.width);
      assert.equal(h.callbacks.card.at(-1)[2].height, c.height);
    }
    h.scene.dispose();
    assert.equal(h.windowListeners.size, 0);
    assert.equal(h.viewportListeners.size, 0);
  }
});

test("resize and display DPI changes share one projection and preserve zone hit coordinates", () => {
  const h = harness();
  h.scene.update(
    snapshot({
      hand: 5,
      prompt: {
        id: "resize-place",
        kind: 18,
        actions: [{ id: "zone2", player: 0, location: 8, sequence: 2 }],
      },
    }),
  );
  h.tick();
  const sizes = [
    {
      width: 1280,
      height: 803,
      cssWidth: 2056,
      cssHeight: 1290,
      dpr: 2,
      event: "window",
    },
    {
      width: 1280,
      height: 960,
      cssWidth: 960,
      cssHeight: 720,
      dpr: 1.5,
      event: "observer",
    },
    {
      width: 720,
      height: 1280,
      cssWidth: 540,
      cssHeight: 960,
      dpr: 3,
      event: "viewport",
    },
  ];
  for (const size of sizes) {
    h.host.clientWidth = size.width;
    h.host.clientHeight = size.height;
    h.rect.width = size.cssWidth;
    h.rect.height = size.cssHeight;
    h.window.devicePixelRatio = size.dpr;
    if (size.event === "window") h.windowListeners.get("resize")();
    else if (size.event === "viewport") h.viewportListeners.get("resize")();
    else h.resize();
    h.tick();
    assert.equal(h.renderer.pixelRatio, Math.min(2, size.dpr));
    assert.deepEqual(h.renderer.size, {
      width: size.cssWidth,
      height: size.cssHeight,
    });
    const zone = h.objects(
      (o) =>
        o.userData.kind === "zone" &&
        o.userData.player === 0 &&
        o.userData.location === 8 &&
        o.userData.sequence === 2,
    )[0];
    h.scene.canvas.dispatch(
      "click",
      h.point(zone.getWorldPosition(new THREE.Vector3()).toArray()),
    );
    assert.equal(h.callbacks.zone.at(-1)[0].actions[0].id, "zone2");
    const bounds = h.scene.project({
      player: 0,
      location: 2,
      sequence: 0,
    }).bounds;
    assert.ok(h.scene.camera.aspect >= 1.4 ? bounds.top < size.height : bounds.bottom <= size.height);
  }
  const before = h.callbacks.zone.length;
  h.scene.canvas.dispatch("click", {
    clientX: h.rect.left - 1,
    clientY: h.rect.top + 10,
  });
  h.scene.canvas.dispatch("click", { clientX: NaN, clientY: 0 });
  assert.equal(h.callbacks.zone.length, before);
  h.scene.dispose();
});

test('Star Court meshes retain exact place responses and disappear when a native scene or disabled 3D is selected',()=>{
  const h=harness(),state=snapshot({hand:5,prompt:{id:'star-place',kind:18,actions:[{id:'star-spell',player:0,location:8,sequence:2}]}});
  state.scene_id='light-court';state.scene_enabled=true;h.scene.update(state);h.tick();
  const court=h.objects(object=>object.name==='light-duel-court')[0];assert.equal(court.visible,true);
  const ground=h.objects(object=>object.name==='native-depth-ground')[0];assert.equal(ground.visible,false,'the court base is not clipped by the legacy invisible depth plane');
  assert.ok(h.requests.some(request=>request.url===LIGHT_DUEL_COURT.background));
  const cornerMarks=h.objects(object=>object.geometry?.parameters?.width===.105 && Math.abs(object.geometry.parameters.height-.98)<1e-9),
    centerLines=h.objects(object=>object.geometry?.parameters?.width===.071),
    permanentMarks=[...cornerMarks,...centerLines];
  assert.equal(cornerMarks.length,176,'all 22 unique native card anchors have their eight corner segments');
  assert.equal(centerLines.length,3,'the three native center-line segments remain available for other scenes');
  const assertMarksVisible=visible=>assert.ok(permanentMarks.every(mesh=>mesh.visible===visible),visible?'native scenes restore every permanent board marking':'the light sanctuary hides every permanent corner and center line');
  assertMarksVisible(false);
  const zone=h.objects(object=>object.userData.kind==='zone'&&object.userData.player===0&&object.userData.location===8&&object.userData.sequence===2)[0];
  assert.equal(zone.visible,true);assert.equal(zone.userData.selectable,true);
  assert.ok(zone.material.opacity>0 && zone.userData.border.visible && zone.userData.border.material.opacity>0,'the separate legal-place surface and border remain visible');
  assert.ok(h.objects(object=>object.userData.kind==='zone' && object!==zone).every(mesh=>mesh.material.opacity===0),'unrequested native places remain unhighlighted');
  h.scene.canvas.dispatch('click',h.point(zone.getWorldPosition(new THREE.Vector3()).toArray()));
  assert.equal(h.callbacks.zone.at(-1)[0].actions[0].id,'star-spell');
  h.scene.setScene('duel-city');h.tick();assert.equal(court.visible,false);assert.equal(ground.visible,true,'direct scene switches restore the native plane immediately');assertMarksVisible(true);
  h.scene.update({...state,scene_id:'classic'});h.tick();assert.equal(court.visible,false);assert.equal(ground.visible,true);assertMarksVisible(true);
  h.scene.update({...state,scene_enabled:false});h.tick();assert.equal(court.visible,false);assert.equal(ground.visible,true,'disabled 3D restores the native fallback');assertMarksVisible(true);
  assert.deepEqual([...h.scene.camera.position.toArray()],[0,95,37]);
  h.scene.update(state);h.tick();assert.equal(court.visible,true);assert.equal(ground.visible,false);assertMarksVisible(false);
  h.scene.dispose();
});

test('Star Court card availability follows the viewer and daylight places retain readable borders with exact engine references',()=>{
  for(const viewer of [0,1]) {
    const h=harness({playerId:viewer===0?'A':'B'}),state=snapshot({viewer,hand:0,monster:true});
    state.players[1].zones.monster=[{...state.players[0].zones.monster[0]}];
    state.scene_id='light-court';state.scene_enabled=true;
    state.prompt={id:'court-targets',kind:15,actions:state.players.map((player,index)=>({id:`target-${index}`,card:{...player.zones.monster[0],player:index}}))};
    h.scene.update(state);h.tick();
    const records=h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record),
      own=records.find(record=>record.card.player===viewer),enemy=records.find(record=>record.card.player!==viewer),
      anchors=records.map(record=>record.target.position.clone());
    assert.equal(own.highlight.material.color.getHex(),0xf2e8cb);assert.equal(enemy.highlight.material.color.getHex(),0xe6aaa7);
    assert.ok(records.every(record=>record.actions[0]===state.prompt.actions[record.card.player]),'the palette preserves original target response objects');
    h.scene.setSelection([{player:viewer,location:4,sequence:0}]);h.tick();
    assert.equal(own.highlight.material.color.getHex(),0xefc574);assert.equal(own.highlight.material.opacity,.85);
    h.scene.setScene('classic');h.tick();
    assert.equal(own.highlight.material.color.getHex(),0xe8c881);assert.equal(enemy.highlight.material.color.getHex(),0x005aff);
    assert.ok(records.every((record,index)=>record.target.position.equals(anchors[index])),'visual scene changes retain native anchors');
    h.scene.update({...state,scene_enabled:false});h.scene.setSelection([{player:viewer,location:4,sequence:0}]);h.tick();
    assert.equal(own.highlight.material.color.getHex(),0xe8c881);assert.equal(enemy.highlight.material.color.getHex(),0x005aff);
    h.scene.setSelection([]);
    const places={...state,prompt:{id:'court-place',kind:18,actions:[{id:'place-self',player:viewer,location:8,sequence:2},{id:'place-opponent',player:1-viewer,location:8,sequence:2}]}};
    h.scene.update(places);h.tick();
    for(const player of [viewer,1-viewer]) {
      const zone=h.objects(object=>object.userData.kind==='zone'&&object.userData.player===player&&object.userData.location===8&&object.userData.sequence===2)[0];
      assert.equal(zone.material.color.getHex(),0x536981);
      h.scene.canvas.dispatch('click',h.point(zone.getWorldPosition(new THREE.Vector3()).toArray()));
      assert.equal(h.callbacks.zone.at(-1)[0].actions[0],places.prompt.actions[player===viewer?0:1]);
    }
    h.scene.update({...places,scene_id:'duel-city'});h.tick();
    assert.ok(h.objects(object=>object.userData.kind==='zone'&&object.userData.selectable).every(zone=>zone.material.color.getHex()===0x74daf9));
    h.scene.dispose();
  }
});

function cloudFixtureParts(hit) {
  const object=hit.parent,
    cloud=object.children.find(child=>child.userData.kind==='light-instrument-decoration'),
    inscription=object.children.find(child=>Object.hasOwn(child.userData,'text')),
    response=object.children.find(child=>child.geometry?.type==='RingGeometry' && child.geometry.parameters.outerRadius===2.12),
    native=object.children.filter(child=>child.isMesh && child!==hit && child!==inscription && child!==response);
  assert.ok(cloud && inscription && response && native.length,'each native fixture retains its cloud, label, response and original artwork');
  return {hit,object,cloud,inscription,response,native};
}
function assertCloudFixtureRoute(parts,active) {
  for(const {hit,object,cloud,inscription,response,native} of parts) {
    assert.equal(cloud.visible,active,`${hit.userData.id}: cloud visibility`);
    assert.ok(native.every(mesh=>mesh.visible===!active),`${hit.userData.id}: original artwork visibility`);
    assert.equal(object.userData.glow.visible,!active,`${hit.userData.id}: original glow visibility`);
    assert.equal(response.visible,!active,`${hit.userData.id}: original response ring visibility`);
    assert.equal(inscription.visible,hit.userData.id!=='timer',`${hit.userData.id}: the clock is supplied by the projected DOM timer`);
    assert.equal(inscription.position.y,active?.40:cloud.userData.instrumentKind<2?.535:.19);
    assert.equal(inscription.userData.textColor,active?'#263248':'#263e50');
    assert.equal(inscription.userData.textStyle,active?'cloud':'native');
  }
}

test('the original timer plate has no turn number and exposes its authored label projection for the single duel clock',()=>{
  const h=harness(),base=snapshot({hand:0});base.turn=7;
  for(const scene_id of ['duel-city','light-court','classic']) {
    h.scene.update({...base,scene_id});h.tick(1);
    const timer=h.objects(object=>object.userData.kind==='fixture'&&object.userData.id==='timer')[0],{inscription}=cloudFixtureParts(timer),anchor=h.scene.projectInstrumentPosition('timer'),
      expected=inscription.getWorldPosition(new THREE.Vector3()).project(h.scene.camera);
    assert.equal(inscription.visible,false);assert.equal(inscription.userData.text,'');
    assert.ok(Math.abs(anchor.normalizedX-(expected.x+1)*.5)<1e-9);assert.ok(Math.abs(anchor.normalizedY-(1-expected.y)*.5)<1e-9);
    assert.equal(anchor.x,anchor.normalizedX*h.host.clientWidth);assert.equal(anchor.y,anchor.normalizedY*h.host.clientHeight);
    assert.equal(anchor.clientX,h.rect.left+anchor.normalizedX*h.rect.width);assert.equal(anchor.clientY,h.rect.top+anchor.normalizedY*h.rect.height);
  }
  h.host.clientWidth=800;h.host.clientHeight=800;h.rect.width=600;h.rect.height=600;h.scene.refreshLayout();h.tick(1);
  const anchor=h.scene.projectInstrumentPosition('timer');assert.equal(anchor.width,800);assert.equal(anchor.height,800);assert.equal(h.scene.projectInstrumentPosition('missing'),null);
  h.scene.dispose();assert.equal(h.scene.projectInstrumentPosition('timer'),null);
});

test('the six cloud instruments retain native labels, phase and pile actions, and real hover/press feedback across theme routes',()=>{
  const actions=[0,1].flatMap(player=>[16,32].map(location=>({id:`cloud-${player}-${location}`,kind:'activate',card:{player,location,sequence:0}}))),
    h=harness(),state=snapshot({hand:0,prompt:{id:'cloud-piles',kind:11,actions}});
  state.scene_id='light-court';state.scene_enabled=true;state.turn=3;state.phase='战斗阶段';
  for(const player of state.players)for(const [zone,location] of [['grave',16],['banished',32]])player.zones[zone]=[{code:89631139,position:1,sequence:0,location}];
  h.scene.update(state);h.tick();
  const parts=h.objects(object=>object.userData.kind==='fixture').map(cloudFixtureParts);
  assert.equal(parts.length,6);
  assert.deepEqual(parts.map(part=>part.hit.userData.id).sort(),['far-banish','far-grave','near-banish','near-grave','phase','timer']);
  assertCloudFixtureRoute(parts,true);
  const raster=value=>h.textCalls.findLast(call=>call.value===value);
  assert.match(raster('BATTLE').font,/700 152px/,'the phase inscription uses larger, heavier raster text at the original mesh anchor');
  assert.match(raster('1').font,/700 176px/,'cloud counts retain their native geometry while improving readable glyph height');
  assert.equal(raster('1').color,'#263248');
  for(const {hit,cloud,inscription} of parts) {
    const worldScale=cloud.getWorldScale(new THREE.Vector3());
    assert.ok(worldScale.toArray().every(value=>Math.abs(value-1)<1e-9),'native parent scale is cancelled only for cloud decoration');
    assert.equal(hit.geometry.parameters.radiusTop,2.3);assert.equal(hit.geometry.parameters.height,.58);assert.equal(hit.position.y,.32);
    assert.equal(inscription.userData.text,hit.userData.id==='phase'?'BATTLE':hit.userData.id==='timer'?'':'1');
    if(!hit.userData.zone)continue;
    const player=hit.userData.side,location=hit.userData.zone==='grave'?16:32,
      action=actions.find(action=>action.card.player===player && action.card.location===location);
    assert.equal(hit.userData.actions[0],action,'the original engine action object stays on the native collider');
    h.scene.canvas.dispatch('click',h.point(hit.getWorldPosition(new THREE.Vector3()).toArray()));
    const [ref]=h.callbacks.zone.at(-1);assert.equal(ref.player,player);assert.equal(ref.zone,hit.userData.zone);assert.equal(ref.actions[0],action);
  }
  const phase=parts.find(part=>part.hit.userData.id==='phase');
  h.scene.canvas.dispatch('click',h.point(phase.hit.getWorldPosition(new THREE.Vector3()).toArray()));assert.equal(h.callbacks.phase.length,1);
  const grave=parts.find(part=>part.hit.userData.id==='near-grave'),body=grave.cloud.getObjectByName('light-instrument-cloud-body'),
    rim=grave.cloud.getObjectByName('light-instrument-cloud-rim'),point=h.point(grave.hit.getWorldPosition(new THREE.Vector3()).toArray()),
    idleOpacity=rim.material.opacity,idleColor=rim.material.color.getHex(),cloudPose={position:grave.cloud.position.clone(),scale:grave.cloud.scale.clone()};
  assert.equal(body.material.uniforms.feedback.value,0);assert.equal(body.material.uniforms.available.value,1);
  h.scene.canvas.dispatch('pointermove',point);h.tick();
  assert.equal(body.material.uniforms.feedback.value,.58);assert.ok(rim.material.opacity>idleOpacity);assert.notEqual(rim.material.color.getHex(),idleColor);
  const hoverOpacity=rim.material.opacity,hoverColor=rim.material.color.getHex();
  h.scene.canvas.dispatch('pointerdown',point);h.tick();
  assert.equal(body.material.uniforms.feedback.value,1);assert.ok(rim.material.opacity>hoverOpacity);assert.notEqual(rim.material.color.getHex(),hoverColor);
  assert.ok(grave.cloud.position.equals(cloudPose.position) && grave.cloud.scale.equals(cloudPose.scale),'feedback changes only the cloud material, preserving its placement');
  h.scene.canvas.dispatch('pointerup',point);h.scene.canvas.dispatch('pointerleave');h.tick();
  assert.equal(body.material.uniforms.feedback.value,0);assert.equal(rim.material.opacity,idleOpacity);assert.equal(rim.material.color.getHex(),idleColor);
  for(const scene_id of ['duel-city','classic']) {
    h.scene.update({...state,scene_id});h.tick();assertCloudFixtureRoute(parts,false);
    assert.match(raster('BATTLE').font,/600 84px Georgia/,'native scenes restore their exact original number/phase typography');
    h.scene.canvas.dispatch('click',h.point(phase.hit.getWorldPosition(new THREE.Vector3()).toArray()));
  }
  assert.equal(h.callbacks.phase.length,3,'phase input works before and after both scene switches');
  h.scene.update({...state,scene_enabled:false});h.tick();assertCloudFixtureRoute(parts,false);
  h.scene.update({...state,prompt:null});h.tick();assertCloudFixtureRoute(parts,true);assert.equal(body.material.uniforms.available.value,0,'action availability follows the engine prompt rather than the visual route');
  h.scene.dispose();
});

test('late exact native fixture geometry preserves all cloud roots, colliders and labels without re-showing native discs',async()=>{
  let release;const gate=new Promise(resolve=>{release=resolve;}),requests=[],
    h=harness({buffers:new Map(),fetch:async url=>{
      requests.push(url);
      if(url.endsWith('.json')){await gate;return {ok:true,json:async()=>nativeInstrumentMetadata};}
      return {ok:true,arrayBuffer:async()=>nativeInstrumentBytes.buffer.slice(nativeInstrumentBytes.byteOffset,nativeInstrumentBytes.byteOffset+nativeInstrumentBytes.byteLength)};
    }}),state={...snapshot({hand:0}),scene_id:'light-court',scene_enabled:true};
  h.scene.update(state);h.tick();
  const before=h.objects(object=>object.userData.kind==='fixture').map(cloudFixtureParts);
  assertCloudFixtureRoute(before,true);
  let completed=false;h.scene.ready.then(()=>{completed=true;});await Promise.resolve();assert.equal(completed,false);
  release();await h.scene.ready;h.tick();
  const after=h.objects(object=>object.userData.kind==='fixture').map(cloudFixtureParts);
  assert.equal(after.length,6);assertCloudFixtureRoute(after,true);
  for(const [index,part] of after.entries()) {
    assert.equal(part.hit,before[index].hit);assert.equal(part.cloud,before[index].cloud);assert.equal(part.inscription,before[index].inscription);
    assert.equal(part.cloud.parent,part.object,'loading original artwork never removes its sibling cloud root');
    assert.ok(part.object.userData.glow.geometry.attributes.position.count>1000,'the delayed exact geometry did complete');
  }
  assert.equal(requests.length,2);
  h.scene.update({...state,scene_id:'classic'});h.tick();assertCloudFixtureRoute(after,false);
  h.scene.update({...state,revision:2});h.tick();assertCloudFixtureRoute(after,true);
  h.scene.dispose();
});

test("visible LP, card reader and duel controls leave every native hand card an exposed hit area", () => {
  const logical = [
    { left: 18, right: 370, top: 594, bottom: 700 },
    { left: 966, right: 1262, top: 630, bottom: 700 },
    { left: 14, right: 300, top: 14, bottom: 560 },
  ];
  const scale = 0.75,
    rect = { left: 48, top: 20, width: 960, height: 540 };
  const obstacles = logical.map((r) => ({
    getBoundingClientRect: () => ({
      left: rect.left + r.left * scale,
      top: rect.top + r.top * scale,
      width: (r.right - r.left) * scale,
      height: (r.bottom - r.top) * scale,
    }),
  }));
  const h = harness({ obstacles });
  h.scene.update(snapshot({ hand: 10 }));
  h.tick();
  const hands = h
    .objects(
      (o) => o.userData.kind === "card" && o.userData.record.zone === "hand",
    )
    .map((o) => o.userData.record);
  const faces = hands.map((r) => r.face),
    v = measureDuelViewport(h.host);
  for (const hand of hands) {
    const bounds = cardBounds(hand, h.scene.camera, v);
    assert.ok(
      Math.min(bounds.right, 962) - Math.max(bounds.left, 374) >= 24,
      `card ${hand.card.sequence} keeps native 18 CSS-pixel access`,
    );
    assert.ok(
      accessiblePoint(h, hand, faces, logical),
      `card ${hand.card.sequence} remains clickable outside the HUD`,
    );
  }
  logical[0].right = 500;
  h.scene.refreshLayout();
  h.tick();
  assert.ok(
    h.scene.project({ player: 0, location: 2, sequence: 0 }).bounds.left >=
      503.9,
    "changing a visible panel can refresh the native hand safe area",
  );
  h.scene.dispose();
});

test("large native hands reveal every card with keyboard, wheel and drag without consuming unrelated events", () => {
  const h = harness({
    width: 2560,
    height: (2560 * 2580) / 4112,
    rect: { width: 2056, height: 1290 },
    dpr: 2,
  });
  h.scene.update(snapshot({ hand: 20 }));
  h.tick();
  const hands = h
      .objects(
        (o) => o.userData.kind === "card" && o.userData.record.zone === "hand",
      )
      .map((o) => o.userData.record),
    v = measureDuelViewport(h.host);
  assert.equal(
    cardPose(0, "hand", 0, 20).position[0],
    -38,
    "large hands keep the authored 4-unit spacing",
  );
  for (let sequence = 0; sequence < 20; sequence++) {
    h.scene.canvas.dispatch("keydown", { key: "ArrowRight" });
    h.tick();
    const bounds = h.scene.project({ player: 0, location: 2, sequence }).bounds;
    assert.ok(
      bounds.left >= 0 &&
        bounds.right <= v.width &&
        bounds.top >= 0 &&
        bounds.bottom <= v.height,
      `keyboard reveals complete card ${sequence}`,
    );
    h.scene.canvas.dispatch("keydown", { key: "Enter" });
    h.tick();
    assert.equal(h.callbacks.card.at(-1)[0].sequence, sequence);
  }
  const last = hands[19],
    point = h.point(last.group.position.toArray()),
    before = last.group.position.x;
  assert.equal(
    h.scene.canvas.dispatch("wheel", { ...point, deltaY: -100 }),
    true,
    "wheel over the hand pans it",
  );
  h.tick();
  assert.ok(last.group.position.x > before);
  const shifted = last.group.position.x;
  assert.equal(
    h.scene.canvas.dispatch("wheel", { ...point, deltaY: 100, ctrlKey: true }),
    false,
    "browser zoom is preserved",
  );
  assert.equal(
    h.scene.canvas.dispatch("wheel", {
      ...point,
      deltaY: 100,
      target: { tag: "button" },
    }),
    false,
    "overlay controls keep their wheel events",
  );
  assert.equal(
    h.scene.canvas.dispatch("wheel", {
      clientX: h.rect.left + 10,
      clientY: h.rect.top + 10,
      deltaY: 100,
    }),
    false,
    "field wheel events are untouched",
  );
  assert.equal(
    h.scene.canvas.dispatch("keydown", {
      key: "ArrowRight",
      target: { tag: "input" },
    }),
    false,
  );
  h.tick();
  assert.equal(last.group.position.x, shifted);
  const dragPoint = accessiblePoint(
    h,
    last,
    hands.map((r) => r.face),
  );
  assert.ok(dragPoint);
  h.scene.canvas.dispatch("pointerdown", { ...dragPoint, pointerId: 4 });
  h.scene.canvas.dispatch("pointermove", {
    ...dragPoint,
    clientX: dragPoint.clientX + 120,
    pointerId: 4,
  });
  h.tick();
  assert.ok(
    last.group.position.x > shifted,
    "native horizontal drag pans the hand",
  );
  h.scene.canvas.dispatch("pointerup", { ...dragPoint, pointerId: 4 });
  const clicks = h.callbacks.card.length;
  h.scene.canvas.dispatch("click", dragPoint);
  assert.equal(
    h.callbacks.card.length,
    clicks,
    "drag release cannot accidentally activate a card",
  );
  const center = hands.find((r) => Math.abs(r.group.position.x) < 6),
    panPoint = h.point(center.group.position.toArray());
  assert.equal(
    h.scene.canvas.dispatch("wheel", { ...panPoint, deltaY: -1, deltaMode: 2 }),
    true,
  );
  h.tick();
  const first = hands[0],
    firstPoint = accessiblePoint(
      h,
      first,
      hands.map((r) => r.face),
    );
  assert.ok(firstPoint);
  h.scene.canvas.dispatch("pointerdown", firstPoint);
  h.scene.canvas.dispatch("pointerup", firstPoint);
  h.scene.canvas.dispatch("click", firstPoint);
  assert.equal(
    h.callbacks.card.at(-1)[0].sequence,
    0,
    "panning reveals a pointer-accessible card at the opposite edge",
  );
  h.scene.update(snapshot({ hand: 5 }));
  h.tick();
  const returned = h.objects(
    (o) =>
      o.userData.kind === "card" &&
      o.userData.record.zone === "hand" &&
      o.userData.record.card.sequence === 0,
  )[0].userData.record;
  assert.ok(
    returned.target.position.distanceTo(
      new THREE.Vector3(...cardPose(0, "hand", 0, 5).position),
    ) < 1e-8,
    "small hands restore their native anchor",
  );
  h.scene.dispose();
});

test("native fan uses tilted local depth and camera settings follow the active scene", () => {
  const pose = cardPose(0, "hand", 0, 5),
    arc = 8 * (8 * 0.0055 + 0.08),
    angle = (20 * Math.PI) / 180;
  assert.ok(Math.abs(pose.position[1] - (15 - Math.sin(angle) * arc)) < 1e-10);
  assert.ok(
    Math.abs(pose.position[2] - (30.75 + Math.cos(angle) * arc)) < 1e-10,
  );
  const appeal = cardPose(0, "hand", 0, 5, { appealed: true });
  assert.ok(appeal.position[1] > pose.position[1]);
  assert.ok(appeal.position[2] < pose.position[2]);
  assert.deepEqual(sceneCameraSettings("duel-city", 16 / 9, false), {
    position: [0, 95, -37],
    angle: 70,
    fov: 30,
    city: false,
  });
  const squareCamera = sceneCameraSettings("duel-city", 1);
  assert.deepEqual(squareCamera.position, [0, 95, -37]);
  assert.equal(squareCamera.angle, 70);
  assert.equal(squareCamera.city, false);
  assert.ok(
    Math.abs(
      Math.tan((squareCamera.fov * Math.PI) / 360) -
        (Math.tan((38 * Math.PI) / 360) * 16) / 9,
    ) < 1e-10,
    "taller windows preserve the authored horizontal field of view",
  );
});

test("Mac fullscreen projection keeps the authored field of view with a full hand", () => {
  const h = harness({width:2560,height:1606.22568,rect:{width:2056,height:1290},dpr:2});
  for (const count of [2,5,8,10]) {
    h.scene.update(snapshot({hand:count}));
    h.tick();
    assert.equal(h.scene.camera.fov,38,"hand corners do not resize the whole desktop court");
    const centre = cardPose(0,"hand",Math.floor(count / 2),count);
    h.renderer.domElement.dispatch("click",h.point(centre.position));
    assert.equal(h.callbacks.card.at(-1)?.[0].sequence,Math.floor(count / 2));
  }
  assert.equal(sceneCameraSettings("duel-city",2056/1290).fov,38);
  assert.equal(sceneCameraSettings("duel-city",32/9).fov,40,"native ultrawide compensation is preserved");
  h.scene.dispose();
});

test("opponent hand uses Unity's plane rotation order after reflecting Z", () => {
  const pose = cardPose(1,"hand",2,5,{appealed:true}),
    actual = new THREE.Quaternion().fromArray(pose.quaternion),
    expected = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),Math.PI)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0),-20*Math.PI/180));
  assert.ok(actual.angleTo(expected)<1e-7);
  const front = new THREE.Vector3(0,1,0).applyQuaternion(actual);
  assert.ok(Math.abs(front.z-Math.sin(20*Math.PI/180))<1e-10,"far hand keeps the native plane normal");
});

test("presentation pause completes the current motion and holds the next public event", () => {
  let now=0;
  const clock={paused:false,speed:2,now:()=>now},h=harness({presentationClock:clock}),base=snapshot({animations:true});
  h.scene.update(base);now=1000;h.tick(1000);
  const next=snapshot({hand:0,monster:true,animations:true});next.playback_speed=2;
  next.events=[{id:1,type:'move',from:{player:0,location:2,sequence:0},to:{player:0,location:4,sequence:0},from_position:1,to_position:1,card:{code:89631139}},
    {id:2,type:'targets',targets:[{player:0,location:4,sequence:0}]},
    {id:3,type:'targets',targets:[{player:0,location:4,sequence:0}]}];
  h.scene.update(next);now=1100;h.tick(100);
  const record=h.objects(o=>o.userData.kind==='card'&&o.userData.record.zone==='monster')[0].userData.record;
  assert.ok(record.motion,"clock speed must not be multiplied by snapshot speed again");
  clock.paused=true;now=5000;h.tick(3900);
  assert.equal(record.motion,null,"native Stop lets the active card finish moving");
  assert.equal(h.scene.pendingPublicEventCount,2,"both target messages wait until the moving card reaches its native package boundary");
  const renders=h.renderer.scenes.length;h.tick(500);
  assert.ok(h.renderer.scenes.length>renders,"paused playback still renders the current field");
  clock.paused=false;now=5010;h.tick(10);
  assert.equal(h.scene.pendingPublicEventCount,1);now=5510;h.tick(500);assert.equal(h.scene.pendingPublicEventCount,0);
  now=6500;h.tick(1490);assert.equal(h.scene.pendingPresentationDuration,0);
  h.scene.dispose();
});

test("nearest fixture wins over cards behind it and occupied place selectors keep the exact engine reference", () => {
  const card = {
      userData: {
        kind: "card",
        record: { card: { player: 1, location: 4, sequence: 5 } },
      },
    },
    fixture = { userData: { kind: "fixture" } },
    zone = {
      userData: {
        kind: "zone",
        player: 1,
        location: 4,
        sequence: 5,
        selectable: true,
        placeSelection: true,
      },
    };
  assert.equal(
    resolveSceneHit([
      { distance: 2, object: card },
      { distance: 1, object: fixture },
    ]),
    fixture,
  );
  assert.equal(
    resolveSceneHit([
      { distance: 1, object: card },
      { distance: 1.1, object: zone },
    ]),
    zone,
  );
  zone.userData.player = 0;
  assert.equal(
    resolveSceneHit([
      { distance: 1, object: card },
      { distance: 1.1, object: zone },
    ]),
    card,
  );
  fixture.parent = { visible: false };
  assert.equal(
    resolveSceneHit([
      { distance: 2, object: card },
      { distance: 1, object: fixture },
    ]),
    card,
  );
});

test("legal place selectors bypass hand occlusion without bypassing piles or unrelated field cards", () => {
  const hand = {
      userData: {
        kind: "card",
        record: { card: { player: 0, location: 2, sequence: 2 } },
      },
    },
    field = {
      userData: {
        kind: "card",
        record: { card: { player: 1, location: 4, sequence: 5 } },
      },
    },
    zone = {
      userData: {
        kind: "zone",
        player: 0,
        location: 8,
        sequence: 2,
        selectable: true,
        placeSelection: true,
      },
    },
    exact = {
      userData: {
        kind: "zone",
        player: 1,
        location: 4,
        sequence: 5,
        selectable: true,
        placeSelection: true,
      },
    },
    pile = { userData: { kind: "pile" } };
  assert.equal(
    resolveSceneHit([
      { distance: 2, object: hand },
      { distance: 5, object: zone },
    ]),
    zone,
  );
  zone.userData.selectable = false;
  assert.equal(
    resolveSceneHit([
      { distance: 2, object: hand },
      { distance: 5, object: zone },
    ]),
    hand,
  );
  zone.userData.selectable = true;
  zone.visible = false;
  assert.equal(
    resolveSceneHit([
      { distance: 2, object: hand },
      { distance: 5, object: zone },
    ]),
    hand,
  );
  zone.visible = true;
  assert.equal(
    resolveSceneHit([
      { distance: 1, object: pile },
      { distance: 2, object: hand },
      { distance: 5, object: zone },
    ]),
    pile,
  );
  assert.equal(
    resolveSceneHit([
      { distance: 2, object: field },
      { distance: 5, object: zone },
    ]),
    field,
  );
  assert.equal(
    resolveSceneHit([
      { distance: 2, object: field },
      { distance: 4, object: zone },
      { distance: 5, object: exact },
    ]),
    exact,
  );
});

test("real card raycast provides hover, click and right-click coordinates after stage scaling", () => {
  const h = harness();
  h.scene.update(
    snapshot({
      prompt: {
        id: "p",
        kind: 11,
        actions: [
          { id: "summon", card: { player: 0, location: 2, sequence: 0 } },
        ],
      },
    }),
  );
  h.tick();
  const position = cardPose(0, "hand", 0, 1).position,
    point = h.point(position),
    canvas = h.scene.canvas;
  canvas.dispatch("pointermove", point);
  canvas.dispatch("pointermove", point);
  assert.equal(h.callbacks.hover.length, 1);
  assert.equal(h.callbacks.hover[0][0].code, 89631139);
  canvas.dispatch("click", point);
  assert.equal(h.callbacks.card.length, 1);
  assert.equal(h.callbacks.card[0][1].actions[0].id, "summon");
  const ui = h.callbacks.card[0][2];
  assert.ok(
    Math.abs(ui.x - ((point.clientX - h.rect.left) / h.rect.width) * 1280) <
      1e-8,
  );
  assert.equal(ui.source, "pointer");
  assert.equal(ui.width, 1280);
  assert.ok(Number.isFinite(ui.anchorX));
  canvas.dispatch("click", { ...point, detail: 2 });
  assert.equal(h.callbacks.card.length, 1);
  assert.equal(canvas.dispatch("contextmenu", { ...point, button: 2 }), true);
  assert.equal(h.callbacks.context.length, 1);
  assert.equal(h.callbacks.context[0][2].button, 2);
  assert.equal(h.callbacks.card.length, 1);
  canvas.dispatch("pointerleave");
  assert.equal(h.callbacks.hover.at(-1)[0], null);
  canvas.dispatch("click", {
    clientX: h.rect.left + 1,
    clientY: h.rect.top + 1,
  });
  assert.equal(h.callbacks.background.length, 1);
  canvas.dispatch("keydown", { key: "ArrowRight" });
  canvas.dispatch("keydown", { key: "Enter" });
  assert.equal(h.callbacks.card.at(-1)[2].source, "keyboard");
  assert.ok(
    h.scene.project({ player: 0, location: 2, sequence: 0 }).anchorY > 0,
  );
  h.scene.dispose();
  assert.equal(canvas.listeners.size, 0);
  assert.equal(h.frames.size, 0);
  assert.equal(h.renderer.lost, 1);
});

test("overlay actions stay in their picker and never highlight or attach to the field host",()=>{
  const h=harness(),host={player:0,location:4,sequence:0,code:89631139},
    overlay={id:'material-effect',kind:'activate',card:{...host,location:0x84,value:0}};
  h.scene.update(snapshot({hand:0,monster:true,prompt:{id:'overlay',kind:16,actions:[overlay]}}));h.tick();
  const record=h.objects(object=>object.userData.kind==='card' && object.userData.record.card.location===4)[0].userData.record;
  assert.equal(record.actions.length,0);assert.equal(record.highlight.material.opacity,0);
  h.scene.setSelection([overlay.card]);h.tick();assert.equal(record.selected,false,'selecting a material does not select its host');
  h.scene.update(snapshot({hand:0,monster:true,prompt:{id:'host',kind:16,actions:[overlay,{id:'host-effect',kind:'activate',card:host}]}}));h.tick();
  assert.deepEqual(Array.from(record.actions,action=>action.id),['host-effect']);
  h.scene.dispose();
});

test("the second native card-selection click reaches the client while idle and zone double clicks remain suppressed",()=>{
  const h=harness(),card={player:0,location:2,sequence:0,code:89631139};
  h.scene.update(snapshot({prompt:{id:'pick',kind:15,min:1,max:1,actions:[{id:'a',card},{id:'b',card:{...card,sequence:1}}]}}));h.tick();
  const point=h.point(cardPose(0,'hand',0,1).position);
  h.scene.canvas.dispatch('click',point);h.scene.canvas.dispatch('click',{...point,detail:2});
  assert.equal(h.callbacks.card.length,2);assert.equal(h.callbacks.card[1][2].clickCount,2);
  h.scene.update(snapshot({prompt:{id:'idle',kind:11,min:1,max:1,actions:[{id:'summon',card}]}}));h.tick();
  h.scene.canvas.dispatch('click',{...point,detail:2});assert.equal(h.callbacks.card.length,2);
  h.scene.dispose();assert.equal(h.scene.canvas.listeners.size,0);
});

test("an occupied field choice uses the zone callback instead of stale card actions", () => {
  const h = harness();
  h.scene.update(
    snapshot({
      hand: 0,
      monster: true,
      prompt: {
        id: "place",
        kind: 18,
        actions: [{ id: "place0", player: 0, location: 4, sequence: 0 }],
      },
    }),
  );
  h.tick();
  h.scene.canvas.dispatch("click", h.point(cardPose(0, "monster", 0).position));
  assert.equal(h.callbacks.card.length, 0);
  assert.equal(h.callbacks.zone.length, 1);
  assert.equal(h.callbacks.zone[0][0].player, 0);
  assert.equal(h.callbacks.zone[0][0].location, 4);
  assert.equal(h.callbacks.zone[0][0].sequence, 0);
  h.scene.dispose();
});

test("ordered spell placement remains clickable through a hovered and appealed hand card", () => {
  const h = harness(),
    idle = snapshot({
      prompt: {
        id: "idle",
        kind: 11,
        actions: [
          { id: "set-hand", card: { player: 0, location: 2, sequence: 0 } },
        ],
      },
    });
  h.scene.update(idle);
  h.tick();
  const hand = h.objects(
    (object) =>
      object.userData.kind === "card" && object.userData.record.zone === "hand",
  )[0].userData.record;
  h.scene.canvas.dispatch(
    "pointermove",
    h.point(hand.group.position.toArray()),
  );
  h.tick();
  h.scene.canvas.dispatch("click", h.point(hand.group.position.toArray()));
  h.tick();
  assert.equal(hand.appealed, true);
  const placement = {
    ...idle,
    prompt: {
      id: "place-spell",
      kind: 18,
      ordered: true,
      min: 1,
      max: 1,
      actions: [{ id: "spell2", player: 0, location: 8, sequence: 2 }],
    },
  };
  h.scene.update(placement);
  h.tick();
  assert.equal(hand.appealed, false);
  const base = cardPose(0, "hand", 0, 1).position;
  assert.ok(
    hand.group.position.distanceTo(new THREE.Vector3(...base)) < 1e-8,
    "placement clears the hand appeal",
  );
  h.scene.canvas.dispatch(
    "pointermove",
    h.point(hand.group.position.toArray()),
  );
  h.tick();
  assert.ok(
    hand.group.position.distanceTo(new THREE.Vector3(...base)) < 1e-8,
    "hover cannot raise hands while placing",
  );
  const zone = h.objects(
      (object) =>
        object.userData.kind === "zone" &&
        object.userData.location === 8 &&
        object.userData.sequence === 2 &&
        object.userData.player === 0,
    )[0],
    point = h.point(zone.getWorldPosition(new THREE.Vector3()).toArray());
  const pointer = new THREE.Vector2(
      ((point.clientX - h.rect.left) / h.rect.width) * 2 - 1,
      (-(point.clientY - h.rect.top) / h.rect.height) * 2 + 1,
    ),
    ray = new THREE.Raycaster();
  ray.setFromCamera(pointer, h.scene.camera);
  // Reproduce a hand intersecting the ray while its return animation has not
  // yet completed; zone selection must work even before that motion settles.
  const obstructed = cardPose(0, "hand", 0, 1, { appealed: true });
  hand.group.position.fromArray(obstructed.position);
  hand.group.quaternion.fromArray(obstructed.quaternion);
  hand.group.updateMatrixWorld(true);
  const hits = ray.intersectObjects([hand.face, zone], false);
  assert.equal(
    hits[0].object,
    hand.face,
    "the real triangle ray meets the hand first",
  );
  assert.equal(
    resolveSceneHit(hits),
    zone,
    "legal placement wins over hand artwork",
  );
  const before = h.callbacks.card.length;
  h.scene.canvas.dispatch("click", point);
  assert.equal(h.callbacks.card.length, before);
  assert.equal(h.callbacks.zone.at(-1)[0].location, 8);
  assert.equal(h.callbacks.zone.at(-1)[0].sequence, 2);
  assert.equal(h.callbacks.zone.at(-1)[0].actions[0].id, "spell2");
  h.scene.update(idle);
  h.tick();
  h.scene.canvas.dispatch(
    "pointermove",
    h.point(hand.group.position.toArray()),
  );
  h.tick();
  assert.ok(
    hand.group.position.distanceTo(new THREE.Vector3(...base)) > 0.1,
    "ordinary hand hover resumes after placement",
  );
  h.scene.dispose();
});

test("shared extra zone keeps player 1 references after viewer rotation and phase remains clickable", () => {
  const h = harness({ playerId: "B" });
  h.scene.update(
    snapshot({
      viewer: 1,
      hand: 0,
      prompt: {
        id: "place",
        kind: 18,
        actions: [{ id: "extra", player: 1, location: 4, sequence: 5 }],
      },
    }),
  );
  h.tick();
  h.scene.canvas.dispatch("click", h.point(cardPose(0, "monster", 5).position));
  assert.equal(h.callbacks.zone.length, 1);
  assert.equal(h.callbacks.zone[0][0].player, 1);
  assert.equal(h.callbacks.zone[0][0].sequence, 5);
  const phase = h.objects(
    (object) =>
      object.userData.kind === "fixture" && object.userData.id === "phase",
  )[0];
  const p = phase.getWorldPosition(new THREE.Vector3());
  h.scene.canvas.dispatch("click", h.point(p.toArray()));
  assert.equal(h.callbacks.phase.length, 1);
  h.scene.dispose();
});

test("card stacks contain individual grounded cards and selection has a transparent centre", () => {
  const h = harness();
  h.scene.update(snapshot());
  h.tick();
  const bodies = h.objects((object) => object.isInstancedMesh);
  assert.ok(bodies.some((body) => body.count === 40));
  const deck = bodies.find((body) => body.count === 40),
    matrix = new THREE.Matrix4(),
    position = new THREE.Vector3();
  deck.getMatrixAt(0, matrix);
  position.setFromMatrixPosition(matrix);
  assert.equal(deck.geometry.parameters.height, 0.09);
  assert.ok(
    Math.abs(
      deck.parent.position.y + position.y - 0.045 - cardStackHeight(40).base,
    ) < 1e-8,
  );
  h.scene.setSelection([{ player: 0, location: 2, sequence: 0 }]);
  h.tick();
  const card = h.objects((object) => object.userData.kind === "card")[0]
    .userData.record;
  assert.equal(card.highlight.geometry.type, "PlaneGeometry");
  assert.equal(card.highlight.material.depthTest, true);
  assert.equal(card.highlight.position.y, -.05);
  assert.ok(h.requests.some(request=>request.url.endsWith("highlight-edge.png")));
  assert.equal(card.highlight.material.opacity, 0.85);
  assert.equal(card.highlight.material.color.getHex(), 0xe8c881);
  const active = h.requests.find(
    (request) => request.url === "/card-image/89631139?width=352",
  );
  assert.ok(active.texture.image);
  const placeholder=card.material.map.image;
  active.fail();
  assert.equal(h.requests.some(request=>request.url==='/card-art/89631139'),false,'full-card failures retain the placeholder without stretching illustration art');
  assert.equal(card.material.map.image,placeholder);
  h.scene.dispose();
});

test("exact-sum field availability removes only impossible action highlights and resets with a new prompt",()=>{
  const h=harness(),state=snapshot({hand:0,monster:true});
  state.players[0].zones.monster.push({...state.players[0].zones.monster[0],sequence:1});
  state.prompt={id:'sum-one',kind:23,actions:state.players[0].zones.monster.map((card,index)=>({id:`material-${index}`,card:{...card,player:0}}))};
  h.scene.update(state);h.scene.setSelection([],{selectableActionIds:['material-0']});h.tick();
  const records=()=>h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record).sort((a,b)=>a.card.sequence-b.card.sequence);
  assert.deepEqual(records().map(record=>Array.from(record.actions,action=>action.id)),[['material-0'],[]]);assert.equal(records()[1].highlight.material.opacity,0);assert.equal(state.prompt.actions.length,2);
  h.scene.update({...state,revision:2});h.tick();assert.equal(records()[1].actions.length,0);
  h.scene.setSelection([{player:0,location:4,sequence:1}],{selectableActionIds:['material-1']});h.tick();assert.equal(records()[1].selected,true);assert.equal(records()[1].actions[0].id,'material-1');assert.equal(records()[1].highlight.material.opacity,.85);
  h.scene.update({...state,revision:3,prompt:{...state.prompt,id:'sum-two'}});h.tick();assert.deepEqual(records().map(record=>record.actions.length),[1,1]);
  h.scene.setSelection([],{selectableActionIds:[]});h.tick();assert.deepEqual(records().map(record=>record.actions.length),[0,0]);
  h.scene.setSelection([]);h.tick();assert.deepEqual(records().map(record=>record.actions.length),[1,1]);h.scene.dispose();
});

test("stack backs cover the physical top face without a competing coplanar overlay", () => {
  const h = harness();
  h.scene.update(snapshot({ hand: 0 }));
  h.tick();
  const deck = h.objects(
    (object) => object.isInstancedMesh && object.count === 40,
  )[0];
  assert.equal(deck.material.length, 6);
  const topMaterial = deck.material[2],
    group = deck.geometry.groups.find((group) => group.materialIndex === 2);
  assert.ok(topMaterial.map.image);
  assert.equal(topMaterial.side, THREE.FrontSide);
  assert.ok(
    deck.material.every((material, index) => index === 2 || !material.map),
  );
  const positions = deck.geometry.attributes.position,
    normals = deck.geometry.attributes.normal,
    uv = deck.geometry.attributes.uv;
  for (let offset = group.start; offset < group.start + group.count; offset++) {
    const index = deck.geometry.index.getX(offset);
    assert.ok(Math.abs(positions.getY(index) - 0.045) < 1e-8);
    assert.equal(normals.getY(index), 1);
    assert.ok(
      Math.abs(
        uv.getX(index) -
          (0.5 + positions.getX(index) / deck.geometry.parameters.width),
      ) < 1e-7,
    );
    assert.ok(
      Math.abs(
        uv.getY(index) -
          (0.5 - positions.getZ(index) / deck.geometry.parameters.depth),
      ) < 1e-7,
    );
  }
  const overlays = deck.parent.children.filter(
    (object) =>
      object.geometry?.type === "PlaneGeometry" &&
      object.material?.map === topMaterial.map,
  );
  assert.equal(
    overlays.length,
    0,
    "a separate back plane would compete with the box top in the GPU depth buffer",
  );
  const origin = deck.localToWorld(
    new THREE.Vector3(0, cardStackHeight(40).height + 10, 0),
  );
  const hits = new THREE.Raycaster(
    origin,
    new THREE.Vector3(0, -1, 0),
  ).intersectObject(deck);
  assert.ok(hits.length > 0);
  assert.equal(hits[0].instanceId, 39);
  assert.equal(hits[0].face.materialIndex, 2);
  const protector = "/test-protector.png",
    state = snapshot({ hand: 0 });
  state.players[0].appearance = { protector: { image: protector } };
  h.scene.update(state);
  h.tick();
  const request = h.requests.find((request) => request.url === protector),
    image = { width: 248, height: 361, tag: "selected-protector" };
  assert.equal(deck.material[2].map, request.texture);
  request.finish(image);
  assert.equal(deck.material[2].map.image, image);
  h.scene.dispose();
});

test("unavailable saved sleeves fall back on cards and piles without loading black placeholders", () => {
  const h = harness(), state = snapshot({monster:true}),
    unavailable = {id:"1075007", image:"/unready-black-sleeve.png", preview_unavailable:true};
  state.players[0].appearance = {protector:unavailable};
  state.players[0].zones.monster[0].position = 8;
  state.players[1].appearance = {protector:unavailable};
  state.players[1].zones.hand = [{code:0,player:1,location:2,sequence:0}];
  h.scene.update(state);
  h.tick();
  const fallback = h.requests.find(request => request.url === "/assets/mac-appearance/sleeve/1070001.png").texture,
    records = [...new Set(h.objects(object => object.userData.kind === "card").map(object => object.userData.record))];
  assert.ok(records.length >= 3);
  assert.ok(records.every(record => record.backMaterial.map === fallback));
  assert.equal(records.find(record => record.zone === "monster").material.map, fallback);
  assert.equal(records.find(record => record.card.player === 1).material.map, fallback);
  const piles = h.objects(object => object.isInstancedMesh && object.material?.[2]?.map);
  assert.ok(piles.length >= 2);
  assert.ok(piles.every(pile => pile.material[2].map === fallback));
  assert.equal(h.requests.some(request => request.url === unavailable.image), false);
  assert.equal(state.players[0].appearance.protector.id, "1075007", "the saved selection remains compatible");
  state.players[0].appearance.protector = {id:"1070002",image:"/ready-sleeve.png"};
  h.scene.update(state);
  h.tick();
  const ready = h.requests.find(request => request.url === "/ready-sleeve.png").texture;
  assert.equal(records.find(record => record.card.player === 0).backMaterial.map, ready);
  assert.equal(records.find(record => record.card.player === 1).backMaterial.map, fallback);
  h.scene.dispose();
});

test("extra deck and grave candidates remain actionable through their pile colliders", () => {
  const h = harness(),
    state = snapshot({
      hand: 0,
      prompt: {
        id: "extra",
        kind: 11,
        actions: [
          {
            id: "extra-summon",
            card: { player: 0, location: 64, sequence: 0 },
          },
          {
            id: "grave-activate",
            card: { player: 0, location: 16, sequence: 0 },
          },
        ],
      },
    });
  h.scene.update(state);
  h.tick();
  const extra = h.objects(
    (object) =>
      object.userData.kind === "pile" && object.userData.zone === "extra",
  )[0];
  const point = extra.getWorldPosition(new THREE.Vector3());
  h.scene.canvas.dispatch("click", h.point(point.toArray()));
  assert.equal(h.callbacks.zone[0][0].zone, "extra");
  assert.equal(h.callbacks.zone[0][0].actions[0].id, "extra-summon");
  const grave = h.objects(
    (object) =>
      object.userData.kind === "fixture" && object.userData.id === "near-grave",
  )[0];
  h.scene.canvas.dispatch(
    "click",
    h.point(grave.getWorldPosition(new THREE.Vector3()).toArray()),
  );
  assert.equal(h.callbacks.zone.at(-1)[0].zone, "grave");
  assert.equal(h.callbacks.zone.at(-1)[0].actions[0].id, "grave-activate");
  h.scene.dispose();
});

test("legacy master rules retain native raised pendulum anchors and clickable selectors", () => {
  assert.deepEqual(cardPosition(0, "spell", 6, 1, true, 3), [-30, 10, -15]);
  assert.deepEqual(cardPosition(1, "spell", 7, 1, true, 3), [-30, 10, 10]);
  const h = harness(),
    state = snapshot({
      hand: 0,
      prompt: {
        id: "old-rule",
        kind: 18,
        actions: [{ id: "left-pendulum", player: 0, location: 8, sequence: 6 }],
      },
    });
  state.settings = { master_rule: 3 };
  h.scene.update(state);
  h.tick();
  h.scene.canvas.dispatch(
    "click",
    h.point(cardPose(0, "spell", 6, 1, { masterRule: 3 }).position),
  );
  assert.equal(h.callbacks.zone.length, 1);
  assert.equal(h.callbacks.zone[0][0].sequence, 6);
  assert.equal(h.callbacks.zone[0][0].location, 8);
  h.scene.dispose();
});

test("only new public attack events play and seeking clears transient attacks", () => {
  const h = harness(),
    initial = snapshot({ hand: 0, monster: true, animations: true });
  initial.events = [
    {
      id: 1,
      type: "attack",
      from: { player: 0, location: 4, sequence: 0 },
      to: null,
    },
  ];
  h.scene.update(initial);
  h.tick();
  assert.equal(
    h.objects((object) => object.userData.kind === "native-attack-trail").length,
    0,
  );
  const next = {
    ...initial,
    events: [
      ...initial.events,
      {
        id: 2,
        type: "attack",
        from: { player: 0, location: 4, sequence: 0 },
        to: null,
      },
    ],
  };
  h.scene.update(next);
  h.tick();
  assert.equal(
    h.objects((object) => object.userData.kind === "native-attack-trail").length,
    1,
  );
  h.scene.update(initial, { seek: true });
  h.tick();
  assert.equal(
    h.objects((object) => object.userData.kind === "native-attack-trail").length,
    0,
  );
  h.scene.update(next);
  h.tick();
  assert.equal(
    h.objects((object) => object.userData.kind === "native-attack-trail").length,
    1,
  );
  h.scene.dispose();
});

test("rapid public event batches play once in order and retain captured positions while the board stays current", () => {
  const h = harness(),
    initial = snapshot({ hand: 0, monster: true, animations: true });
  h.scene.update(initial);
  h.tick();
  const from = { player: 0, location: 4, sequence: 0 };
  const next = {
    ...initial,
    events: [
      { id: 4, type: "attack", from, to: null },
      { id: 2, type: "attack", from, to: null },
      { id: 3, type: "summon", kind: "special", at: from },
    ],
  };
  const events = () =>
    h.objects((o) => o.userData.presentationEventId !== undefined);
  h.scene.update(next);
  h.tick();
  assert.deepEqual(
    events().map((o) => o.userData.presentationEventId),
    [2],
  );
  const first = new THREE.Vector3(...events()[0].userData.capturedAnchor);
  h.scene.update(next);
  h.tick(200);
  assert.deepEqual(
    events().map((o) => o.userData.presentationEventId),
    [2],
    "repeated snapshots cannot duplicate or overlap attacks",
  );
  h.tick(1050);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='land-normal-middle').length,1,
    'the queued native summon starts exactly once even when its particles need native inputs');
  assert.ok(h.scene.pendingPresentationDuration>=1000,'the summon retains its native message wait');
  const latest = {
    ...snapshot({ hand: 0, monster: false, animations: true }),
    events: next.events,
  };
  h.scene.update(latest);
  h.tick(200);
  assert.equal(
    h.objects((o) => o.userData.kind === "card").length,
    0,
    "visual playback does not leave a stale clickable board",
  );
  h.tick(800);
  assert.deepEqual(
    events().map((o) => o.userData.presentationEventId),
    [4],
  );
  assert.ok(
    new THREE.Vector3(...events()[0].userData.capturedAnchor).distanceTo(first) < 1e-8,
    "queued presentation retains the original public world position",
  );
  h.tick(1250);
  assert.equal(
    events().length,
    0,
    "the queued effects complete without replaying previous IDs",
  );
  h.scene.dispose();
});

test("a long public presentation FIFO loses no earlier event and seeking clears its pending descriptors", () => {
  const h = harness(),
    initial = snapshot({ hand: 0, monster: true, animations: true }),
    from = { player: 0, location: 4, sequence: 0 },
    battle = (id) => ({
      id,
      type: "battle",
      native_message: 111,
      damage_next: false,
      from,
      to: null,
      attacker: { atk: 3000, def: 2500, position: 1 },
    });
  h.scene.update(initial);
  h.tick();
  const events = Array.from({ length: 100 }, (_, i) => battle(i + 2));
  const next = { ...initial, events };
  h.scene.update(next);
  // A completed browser request lets each hit retire after its native five
  // seconds; permanently pending fixture textures would fill the live pool.
  for (const request of h.requests) request.finish();
  h.tick();
  const ids = [];
  for (let i = 0; i < 100; i++) {
    const attacks = h.objects((o) => o.userData.kind === "native-attack-trail");
    assert.equal(attacks.length, 1, `public event ${i + 2} has exactly one running battle trail`);
    ids.push(attacks[0].userData.presentationEventId);
    if(i===40)h.scene.update({...next,revision:2});
    if (i < 99) h.tick(1250);
  }
  assert.deepEqual(
    ids,
    Array.from({ length: 100 }, (_, i) => i + 2),
    "retain every received public event, including older events beyond the 64 live mesh limit",
  );
  const seekSnapshot = { ...next, events: [...events, battle(102)] };
  h.scene.update(seekSnapshot);
  assert.equal(h.scene.pendingPublicEventCount, 1);
  h.scene.update(seekSnapshot, { seek: true });
  h.tick();
  assert.equal(h.objects((o) => o.userData.kind === "native-attack-trail").length, 0);
  assert.equal(h.scene.pendingPublicEventCount, 0);
  h.scene.update({
    ...seekSnapshot,
    events: [...seekSnapshot.events, battle(103)],
  });
  h.tick();
  assert.deepEqual(
    h
      .objects((o) => o.userData.kind === "native-attack-trail")
      .map((o) => o.userData.presentationEventId),
    [103],
  );
  h.scene.dispose();
});

test('large target lists reveal each card every500ms without allocating the future cues or replaying them on a new revision',()=>{
  const h=harness(),initial=snapshot({hand:0,animations:true});h.scene.update(initial);h.tick(1000);
  const next={...initial,revision:1,events:[{id:1,type:'targets',targets:Array.from({length:100},(_,index)=>({player:index%2,location:4,sequence:index%5}))}]};
  h.scene.update(next);h.tick(1);
  const rings=()=>h.objects(object=>object.geometry?.type==='RingGeometry'&&object.userData.presentationEventId===1);
  assert.equal(rings().length,1);assert.equal(h.scene.pendingPublicEventCount,99);assert.ok(h.scene.pendingPresentationDuration>=49999);
  h.scene.update({...next,revision:2});h.tick(1);assert.equal(rings().length,1);assert.equal(h.scene.pendingPublicEventCount,99);
  const shown=new Set(rings().map(ring=>ring.userData.targetCueIndex));
  for(let index=1;index<100;index++) {h.tick(500);assert.ok(rings().length<=2);for(const ring of rings())shown.add(ring.userData.targetCueIndex);}
  assert.equal(shown.size,100);assert.equal(h.scene.pendingPublicEventCount,0);
  h.tick(500);assert.equal(rings().length,1,'the final native particle outlives its500ms message wait');assert.equal(h.scene.pendingPresentationDuration,0);
  h.tick(500);assert.equal(rings().length,0);
  const later={...next,events:[...next.events,{...next.events[0],id:2}]};h.scene.update(later);h.tick(1);assert.equal(h.scene.pendingPublicEventCount,99);
  h.scene.update(later,{seek:true});h.tick(1);assert.equal(h.scene.pendingPublicEventCount,0);assert.equal(h.objects(object=>object.userData.presentationEventId===2).length,0);
  h.scene.dispose();
});

test('target cues wait for the preceding MOVE, stagger500ms, and stay at their native world positions for one second',()=>{
  const h=harness(),base=snapshot({monster:true,animations:true});h.scene.update(base);h.tick(1000);
  const at={player:0,location:4,sequence:2},other={player:0,location:4,sequence:0},card={...base.players[0].zones.hand[0],...at},next=snapshot({hand:0,monster:true,animations:true});
  next.players[0].zones.grave=[{...card,location:16,sequence:0}];
  next.events=[{id:1,type:'move',from:{player:0,location:2,sequence:0},to:at,from_position:1,to_position:1,card},
    {id:2,type:'targets',targets:[at,other]},
    {id:3,type:'move',from:at,to:{player:0,location:16,sequence:0},from_position:1,to_position:1,card:{...card,location:16,sequence:0}}];
  const rings=()=>h.objects(object=>object.userData.presentationEventId===2&&object.geometry?.type==='RingGeometry');
  h.scene.update(next);h.tick(100);assert.equal(rings().length,0);
  h.tick(500);assert.equal(rings().length,1);assert.equal(rings()[0].userData.targetCueIndex,0);assert.equal(rings()[0].userData.targetCueLifetime,1000);
  const firstAnchor=new THREE.Vector3(...cardPose(0,'monster',2).position).add(new THREE.Vector3(0,.13,0));assert.ok(rings()[0].position.distanceTo(firstAnchor)<1e-9);
  h.tick(499);assert.equal(rings().length,1);h.tick(1);assert.equal(rings().length,2);
  const ghost=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
  assert.equal(ghost.motion.movementStep.toZone,'monster');h.tick(500);assert.equal(rings().length,1);assert.equal(rings()[0].userData.targetCueIndex,1);assert.equal(ghost.motion.movementStep.toZone,'grave');
  h.tick(400);assert.equal(h.scene.pendingPresentationDuration,500);assert.equal(rings().length,1);h.tick(100);assert.equal(rings().length,0);
  h.tick(400);assert.equal(h.scene.pendingPresentationDuration,0);h.scene.dispose();
});

test("disabling animations immediately clears active and queued presentation without losing current card positions", () => {
  const h = harness(),
    initial = snapshot({ hand: 2, monster: true, animations: true }),
    from = { player: 0, location: 4, sequence: 0 };
  h.scene.update(initial);
  h.tick(100);
  const events = [
    { id: 1, type: "attack", from, to: null },
    { id: 2, type: "attack", from, to: null },
  ];
  const next = { ...initial, events };
  h.scene.update(next);
  h.tick(100);
  assert.equal(h.objects((o) => o.userData.kind === "native-attack-trail").length, 1);
  h.scene.update({ ...next, animations_enabled: false });
  h.tick(100);
  assert.equal(h.objects((o) => o.userData.kind === "native-attack-trail").length, 0);
  for (const object of h.objects((o) => o.userData.kind === "card")) {
    const record = object.userData.record;
    assert.equal(record.motion, null);
    assert.equal(record.attack, null);
    assert.ok(record.group.position.distanceTo(record.target.position) < 1e-8);
  }
  h.scene.update(next);
  h.tick(700);
  assert.equal(
    h.objects((o) => o.userData.kind === "native-attack-trail").length,
    0,
    "reenabling animations does not replay disabled events",
  );
  h.scene.dispose();
});

test('terminal rendering survives an idle instrument without actions and drains the remaining presentation',()=>{
  const h=harness(),initial=snapshot({monster:true,animations:true});h.scene.update(initial);h.tick(1000);
  const from={player:0,location:4,sequence:0},next={...initial,revision:2,events:[{id:1,type:'attack',from,to:null}]};
  h.scene.update(next);h.tick(100);
  const fixture=h.objects(o=>o.userData.kind==='fixture')[0];delete fixture.userData.actions;
  assert.doesNotThrow(()=>h.tick(100));assert.ok(h.frames.size>0,'render loop survives missing optional actions');
  h.scene.update({...next,revision:3,status:'ended',prompt:null,winner:'B'});
  for(let i=0;i<10;i++)assert.doesNotThrow(()=>h.tick(300));
  assert.equal(h.scene.pendingPresentationDuration,0);assert.ok(h.frames.size>0);h.scene.dispose();
});

test('native attack declaration waits 200ms without a strike and retains the line through a negating chain',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),from={player:0,location:4,sequence:0};
  h.scene.update(base);h.tick(1000);
  const declaration={id:1,type:'attack',native_message:110,from,to:null},next={...base,events:[declaration]};
  h.scene.update(next);h.tick(1);
  const source=h.objects(object=>object.userData.kind==='card')[0].userData.record;
  const line=()=>h.objects(object=>object.userData.kind==='attack-declaration-line');
  assert.equal(line().length,1);assert.equal(source.attack,undefined);
  assert.equal(h.callbacks.sound.some(([name])=>name.startsWith('attack-a-')),false);
  assert.ok(h.scene.pendingPresentationDuration<=200);
  h.tick(200);assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(line().length,1);
  next.events=[declaration,{id:2,type:'chain',number:1,at:{player:1,location:8,sequence:2}},{id:3,type:'chain_end'},{id:4,type:'attack_disabled',native_message:112}];
  h.scene.update(next);h.tick(1);assert.equal(line().length,1);assert.equal(source.attack,undefined);
  h.tick(548);assert.equal(line().length,1);
  h.tick(2);assert.equal(line().length,0,'chain cleanup and attack cancellation do not consume extra frames');
  assert.equal(h.scene.pendingPublicEventCount,0);
  assert.equal(h.callbacks.sound.some(([name])=>name.startsWith('attack-a-')),false);assert.equal(source.attack,undefined);
  h.scene.dispose();
});

test('native battle starts damage at the low/high impact point and keeps its return animation running',()=>{
  for(const atk of [1500,3700]) {
    const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),from={player:0,location:4,sequence:0};
    base.players[0].lp=8000;base.players[1].lp=8000;h.scene.update(base);h.tick(1000);
    const next={...base,players:base.players.map(player=>({...player})),events:[
      {id:1,type:'attack',native_message:110,from,to:null},
      {id:2,type:'battle',native_message:111,damage_next:true,from,to:null,attacker:{atk,def:2500,position:1},defender:{atk:0,def:0,position:0}},
      {id:3,type:'damage',player:1,value:atk,resulting_lp:8000-atk}]};
    next.players[1].lp=8000-atk;h.scene.update(next);h.tick(1);
    const record=h.objects(object=>object.userData.kind==='card')[0].userData.record;
    h.tick(200);assert.equal(h.objects(object=>object.userData.kind==='attack-declaration-line').length,0);
    assert.equal(record.attack.high,atk>=2000,'Battle numbers override the 3000-ATK later snapshot');
    const impact=atk>=2000?650:400,duration=atk>=2000?1250:1000;
    h.tick(impact-1);assert.equal(h.scene.lifePointPopups.length,0);
    h.tick(1);assert.equal(h.scene.lifePointPopups.length,1);assert.ok(record.attack,'return continues after damage starts');
    assert.equal(h.callbacks.sound.filter(([name])=>name===`attack-a-divine-${atk>=2000?'special':'default'}-01`).length,1);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='direct-attack-rival').length,1);
    h.tick(duration-impact);assert.equal(record.attack,null);
    h.scene.dispose();
  }
});

test('native battle does not begin LP early when a hint or non-damage packet intervened on the wire',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),from={player:0,location:4,sequence:0};
  base.players[0].lp=8000;base.players[1].lp=8000;h.scene.update(base);h.tick(1000);
  h.scene.update({...base,events:[{id:1,type:'battle',native_message:111,damage_next:false,from,to:null,attacker:{atk:1500,def:1000}},
    {id:2,type:'damage',player:1,value:1500,resulting_lp:6500}]});h.tick(1);
  h.tick(400);assert.equal(h.scene.lifePointPopups.length,0);
  h.tick(600);assert.equal(h.scene.lifePointPopups.length,1);
  h.scene.dispose();
});

test('native strike and simultaneous destroyed-card parent movement stay continuous on the return boundary',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),from={player:0,location:4,sequence:0},to={player:1,location:4,sequence:2};
  base.players[0].lp=8000;base.players[1].lp=8000;
  base.players[1].zones.monster=[{...base.players[0].zones.monster[0],atk:4000,sequence:2}];
  h.scene.update(base);h.tick(1000);
  const card={...base.players[0].zones.monster[0],player:0},next={...base,players:base.players.map(player=>({...player,zones:{...player.zones}}))};
  next.players[0].lp=7000;next.players[0].zones.monster=[];next.players[0].zones.grave=[{...card,location:16}];
  next.events=[{id:1,type:'attack',native_message:110,from,to},
    {id:2,type:'battle',native_message:111,damage_next:true,from,to,attacker:{atk:3000,def:2500,position:1},defender:{atk:4000,def:2000,position:1}},
    {id:3,type:'damage',player:0,value:1000,resulting_lp:7000},
    {id:4,type:'move',from,to:{player:0,location:16,sequence:0},from_position:1,to_position:1,card:{...card,location:16}}];
  h.scene.update(next);h.tick(1);
  const ghost=h.objects(object=>object.userData.kind==='presentation-card')[0].userData.record;
  h.tick(200);assert.ok(ghost.attack.high);
  h.tick(650);assert.ok(ghost.attack);assert.equal(h.scene.lifePointPopups.length,1);
  h.tick(599);assert.ok(ghost.motion);const before=ghost.group.position.clone();
  h.tick(1);assert.equal(ghost.attack,null);assert.ok(ghost.motion);
  assert.ok(ghost.group.position.distanceTo(before)<.5,'one millisecond cannot teleport from the old attack anchor to an advanced grave move');
  h.tick(1000);assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
  h.scene.dispose();
});

test('native declaration survives Stop and resumes Battle at its package boundary without double acceleration',()=>{
  let now=0;const clock={paused:false,speed:2,now:()=>now},h=harness({presentationClock:clock}),base=snapshot({hand:0,monster:true,animations:true}),from={player:0,location:4,sequence:0};
  h.scene.update(base);now=1000;h.tick(1000);
  h.scene.update({...base,playback_speed:2,events:[{id:1,type:'attack',native_message:110,from,to:null},
    {id:2,type:'battle',native_message:111,damage_next:false,from,to:null,attacker:{atk:1500,def:1000}}]});
  now=1001;h.tick(1);clock.paused=true;now=5000;h.tick(3999);
  assert.equal(h.scene.pendingPublicEventCount,1);assert.equal(h.objects(object=>object.userData.kind==='attack-declaration-line').length,1);
  assert.equal(h.callbacks.sound.some(([name])=>name==='attack'),false);
  clock.paused=false;now=5001;h.tick(1);
  const record=h.objects(object=>object.userData.kind==='card')[0].userData.record;
  assert.equal(record.attack.high,false);now=5501;h.tick(500);assert.ok(record.attack);
  now=6001;h.tick(500);assert.equal(record.attack,null);h.scene.dispose();
});

test('native terminal clear, seek and disabled animations remove declaration meshes and direct cues',()=>{
  for(const finish of ['terminal','seek','disable']) {
    const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),from={player:0,location:4,sequence:0};
    h.scene.update(base);h.tick(1000);const next={...base,events:[{id:1,type:'attack',native_message:110,from,to:null}]};
    h.scene.update(next);h.tick(1);assert.equal(h.objects(object=>object.userData.kind==='attack-declaration-line').length,1);
    if(finish==='terminal'){h.scene.update({...next,status:'finished',prompt:null,winner:'B'});h.tick(199);assert.equal(h.objects(object=>object.userData.kind==='attack-declaration-line').length,1);h.tick(1);}
    else if(finish==='seek'){h.scene.update(next,{seek:true});h.tick(1);}
    else {h.scene.update({...next,animations_enabled:false});h.tick(1);}
    assert.equal(h.objects(object=>object.userData.kind==='attack-declaration-line').length,0);
    h.scene.dispose();assert.equal(h.host.children.some(node=>node.className==='native-combat-cue'),false);
  }
});

test('Star Court attack feedback follows its owner and scene changes preserve the same live declaration',()=>{
  for(const viewer of [0,1])for(const player of [viewer,1-viewer]) {
    const h=harness({playerId:viewer===0?'A':'B'}),base={...snapshot({viewer,hand:0,monster:true,animations:true}),scene_id:'light-court',scene_enabled:true};
    base.players[1].zones.monster=[{...base.players[0].zones.monster[0]}];
    h.scene.update(base);h.tick(1000);
    h.scene.update({...base,events:[{id:1,type:'attack',native_message:110,from:{player,location:4,sequence:0},to:null}]});h.tick(1);
    const line=h.objects(object=>object.userData.kind==='attack-declaration-line')[0],geometry=line.geometry;
    assert.equal(line.material.color.getHex(),player===viewer?0xefcb8b:0xe6aaa7);
    h.scene.setScene('duel-city');h.tick(1);assert.equal(line.material.color.getHex(),0x81ddf6);
    h.scene.setScene('light-court');h.tick(1);assert.equal(line.material.color.getHex(),player===viewer?0xefcb8b:0xe6aaa7);
    assert.equal(h.objects(object=>object.userData.kind==='attack-declaration-line')[0],line);assert.equal(line.geometry,geometry);
    assert.equal(h.objects(object=>object.userData.kind==='attack-declaration-line').length,1,'changing presentation never replays the public declaration');
    h.scene.dispose();
  }
});

test('direct attacks retain their declaration and sound without a central text banner in either view or scene',()=>{
  for(const scene of ['duel-city','battle-academy','ancient-egypt','light-court'])for(const viewer of [0,1])for(const owner of [0,1]) {
    const h=harness({playerId:viewer===0?'A':'B'}),base=snapshot({hand:0,monster:true,viewer,animations:true});
    base.players[1].zones.monster=[{...base.players[0].zones.monster[0]}];
    try {
      h.scene.setScene(scene);h.scene.update(base);h.tick(1000);
      h.scene.update({...base,events:[{id:1,type:'attack',native_message:110,from:{player:owner,location:4,sequence:0},to:null}]});h.tick(1);
      assert.equal(h.host.children.some(node=>node.className==='native-combat-cue'),false);
      assert.equal(h.objects(object=>object.userData.kind==='attack-declaration-line').length,1);
      assert.equal(h.callbacks.sound.filter(([name])=>name==='da-text').length,1);
      h.tick(200);assert.equal(h.scene.pendingPresentationDuration,0);
      assert.equal(h.host.children.some(node=>node.className==='native-combat-cue'),false);
    } finally {h.scene.dispose();}
  }
});

test('activatable hand glow stays behind card faces and stops after the native legal command expires',()=>{
  const h=harness(),base=snapshot({hand:3,animations:true}),actions=[
    {id:'activate',kind:'activate',card:{...snapshot({hand:3}).players[0].zones.hand[0],player:0}},
    {id:'summon',kind:'summon',card:{...snapshot({hand:3}).players[0].zones.hand[1],player:0}}];
  base.scene_id='classic';base.scene_enabled=false;base.prompt={id:'hand-idle',kind:11,actions};
  h.scene.update(base);h.tick(1000);
  const records=h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record).sort((a,b)=>a.card.sequence-b.card.sequence);
  assert.equal(records[0].highlight.material.color.getHex(),0xf5b44e);
  assert.equal(records[1].highlight.material.color.getHex(),0x005aff);
  for(const record of records) {
    assert.equal(record.highlight.material.depthTest,true);assert.equal(record.glow.material.depthTest,true);
    assert.ok(record.highlight.position.y<record.face.position.y);assert.equal(record.highlight.material.depthWrite,false);
  }
  assert.equal(records[2].highlight.material.opacity,0,'a readable card with no command has no availability glow');
  h.scene.update({...base,prompt:{id:'hand-chain-ended',kind:11,actions:[]}});h.tick(1);
  assert.ok(records.every(record=>record.highlight.material.opacity===0&&record.glow.material.opacity===0));h.scene.dispose();
});

test('native declaration uses masked textured ribbons and battle waits for its native trail cue',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),from={player:0,location:4,sequence:0};
  base.players[0].zones.monster[0].attribute=16;h.scene.update(base);h.tick(1000);
  h.scene.update({...base,events:[{id:1,type:'attack',native_message:110,from,to:null},
    {id:2,type:'battle',native_message:111,damage_next:false,from,to:null,attacker:{atk:3000,def:2500,position:1}}]});h.tick(1);
  const ribbon=h.objects(object=>object.userData.kind==='attack-declaration-line')[0];
  assert.equal(ribbon.geometry.type,'BufferGeometry');assert.equal(ribbon.geometry.attributes.position.count,18);
  const chevron=h.requests.find(request=>request.url.endsWith('attack-chevron.png'));assert.ok(chevron);
  let textureDisposals=0;chevron.texture.addEventListener('dispose',()=>textureDisposals++);
  assert.equal(h.objects(object=>object.geometry?.type==='ConeGeometry').filter(object=>object.userData.kind==='attack-declaration-head').length,0);
  h.tick(200);const trail=h.objects(object=>object.userData.kind==='native-attack-trail')[0];
  assert.equal(trail.material.opacity,0);h.tick(399);assert.equal(trail.material.opacity,0);
  h.tick(1);assert.ok(trail.material.opacity>0);h.tick(250);
  assert.equal(h.objects(object=>object.userData.kind==='native-direct-impact').length,1);
  h.tick(1000);assert.equal(h.objects(object=>object.userData.kind==='native-attack-trail').length,0);
  assert.equal(textureDisposals,0,'finishing a declaration preserves its cached map for later attacks');
  h.scene.dispose();assert.equal(textureDisposals,1,'the scene releases that shared texture exactly once');
});

test('native attacking CardPlane has the same pose at equal elapsed time across frame cadences',()=>{
  for(const atk of [1500,3000])for(const elapsed of [150,300,500,650,900]) {
    const frames=[];
    for(const steps of [1,30]) {
      const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),from={player:0,location:4,sequence:0};
      h.scene.update(base);h.tick(1000);
      h.scene.update({...base,events:[{id:1,type:'battle',native_message:111,damage_next:false,from,
        to:{player:1,location:4,sequence:2},attacker:{atk,def:2500,position:1},defender:{atk:1000,def:1000,position:1}}]});h.tick(1);
      for(let step=0;step<steps;step++)h.tick(elapsed/steps);
      const record=h.objects(object=>object.userData.kind==='card')[0].userData.record;
      frames.push({position:record.group.position.clone(),rotation:record.group.quaternion.clone()});h.scene.dispose();
    }
    assert.ok(frames[0].position.distanceTo(frames[1].position)<1e-8,`ATK ${atk}, elapsed ${elapsed}: position depends only on native time`);
    assert.ok(frames[0].rotation.angleTo(frames[1].rotation)<1e-7,`ATK ${atk}, elapsed ${elapsed}: rotation cannot accumulate per frame`);
  }
});

test('public negation uses the native grayscale particles and sound without extra text or hidden card information',()=>{
  for(const scene of ['classic','light-court'])for(const animations of [true,false]) {
    const h=harness(),base=snapshot({hand:0,monster:true,animations});
    base.scene_id=scene;base.scene_enabled=scene!=='classic';h.scene.update(base);h.tick(1000);
    const next={...base,revision:2,events:[{id:1,type:'chain_negated',number:1,
      at:{player:0,location:4,sequence:0},card:{name:'Hidden sentinel',code:0}}]};
    h.scene.update(next);h.tick(1);
    const cues=()=>h.host.children.filter(node=>node.className==='native-combat-cue');
    assert.equal(cues().length,0);
    if(animations) {
      const card=h.objects(object=>object.userData.kind==='card')[0].userData.record;
      h.tick(100);assert.equal(card.monochrome.value,1);assert.equal(h.objects(object=>object.userData.kind==='native-effect-negated').length,2);
      assert.equal(h.callbacks.sound.filter(([name])=>name==='SE_EFFECT_INVALID').length,1);
      h.scene.update({...next,revision:3});h.tick(300);assert.equal(h.callbacks.sound.filter(([name])=>name==='SE_EFFECT_INVALID').length,1);
      h.tick(600);assert.equal(card.activation,null);assert.equal(card.monochrome.value,0);
      assert.equal(h.objects(object=>object.userData.kind==='native-effect-negated').length,0);
    }
    h.scene.dispose();
  }
});
