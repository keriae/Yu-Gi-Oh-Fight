import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Quaternion,Euler,Vector3} from '../../../clients/web/lib/three/three.module.min.js';
import {nativeHandShufflePose,nativeMoveSpec,nativePathPoint,nativeCurvePath,nativeSetSpec,nativeSummonLayerPose} from '../../../clients/web/duel-native-motion.js';
import {nativeMovementEvents} from '../../../clients/web/duel-movement.js';
import {createDuelAudio} from '../../../clients/web/duel-audio.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

test('native hand shuffle closes its fan and flips backs up in150ms then restores the fan in150ms',()=>{
  assert.equal(nativeHandShufflePose(75).gather,.75);
  assert.equal(nativeHandShufflePose(75).turnAngle,135);
  assert.deepEqual(nativeHandShufflePose(150),{gather:1,spread:0,fan:0,turnAngle:180,duration:300,visible:true});
  assert.equal(nativeHandShufflePose(225).spread,.75);
  assert.equal(nativeHandShufflePose(225).turnAngle,45);
  assert.equal(nativeHandShufflePose(300).visible,false);
  assert.equal(nativeHandShufflePose(225,{fromFaceDown:true,toFaceDown:true}).turnAngle,180);
});

test('a native hand shuffle uses the same owner cards, shows backs at the centre and unfolds their new slots',()=>{
  const h=harness(),base=snapshot({hand:3,animations:true}),codes=[89631139,14558127,97268402];
  base.players[0].zones.hand.forEach((card,index)=>{card.code=codes[index];});
  try {
    h.scene.update(base);h.tick(1000);
    const records=h.objects(object=>object.userData.kind==='card').map(object=>object.userData.record),
      next=snapshot({hand:0,animations:true});
    next.players[0].zones.hand=[...base.players[0].zones.hand].reverse().map((card,sequence)=>({...card,sequence}));
    next.events=[{id:1,type:'shuffle_hand',native_message:33,player:0,count:3}];
    h.scene.update(next);h.tick(1);h.tick(149);
    const gathered=new Quaternion().setFromEuler(new Euler(20*Math.PI/180,0,0,'YXZ'))
      .multiply(new Quaternion().setFromAxisAngle(new Vector3(0,0,1),Math.PI));
    assert.ok(records.every(record=>Math.abs(record.group.position.x)<1e-8));
    assert.ok(records.every(record=>record.group.quaternion.angleTo(gathered)<1e-7));
    assert.equal(h.callbacks.sound.filter(([name])=>name==='shuffle_hand').length,1);
    h.tick(150);h.tick(1);
    assert.ok(records.every(record=>record.group.position.distanceTo(record.target.position)<1e-7));
    assert.ok(records.every(record=>record.group.quaternion.angleTo(record.target.quaternion)<1e-7));
    assert.equal(h.scene.pendingPresentationDuration,0);
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
    assert.ok(records.every(record=>h.objects(object=>object.userData.record===record).length===1));
  } finally {h.scene.dispose();}
});

test('HUD hand shifts preserve native pivot depth and gather every original card at one centre',()=>{
  const obstacle={hidden:false,getBoundingClientRect:()=>({left:600,top:450,right:1008,bottom:560,width:408,height:110})},
    h=harness({obstacles:[obstacle]}),base=snapshot({hand:10,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const cards=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand'),
      records=cards.map(object=>object.userData.record),before=records.map(record=>({position:record.group.position.clone(),rotation:record.group.quaternion.clone()}));
    assert.ok(records[0].target.position.x<-30,'the fixture must shift logical hand coordinates around the HUD');
    h.scene.update({...base,events:[{id:1,type:'shuffle_hand',player:0,count:10}]});h.tick(0);
    for(const [index,record] of records.entries()) {
      assert.ok(record.group.position.distanceTo(before[index].position)<1e-8,'the original group keeps its starting position');
      assert.ok(record.group.quaternion.angleTo(before[index].rotation)<1e-7,'the original group keeps its starting rotation');
    }
    h.tick(150);
    const centre=new Vector3(0,15,30.75);
    assert.ok(records.every(record=>record.group.position.distanceTo(centre)<1e-7),'native Pivot depth reaches zero independently of HUD X shift');
    h.tick(150);
    assert.ok(records.every(record=>record.group.position.distanceTo(record.target.position)<1e-7));
    assert.deepEqual(h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand'),cards,'shuffle keeps the same physical groups');
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
    assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

test('a late RAF samples shuffle on the planned draw clock and releases arrivals at their completed pose',()=>{
  const h=harness(),base=snapshot({hand:1,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const original=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand')[0],
      next=snapshot({hand:3,animations:true});
    next.players[0].zones.deck.length=38;
    next.players[0].zones.hand[1].code=14558127;next.players[0].zones.hand[2].code=97268402;
    next.events=[{id:1,type:'draw',player:0,count:2,cards:[{code:14558127},{code:97268402}]},
      {id:2,type:'shuffle_hand',player:0,count:3}];
    h.scene.update(next);h.tick(1);
    const arrivals=h.objects(object=>object.userData.kind==='presentation-card').map(object=>object.userData.record),
      plannedShuffle=arrivals[0].motion.start+700;
    h.tick(739);
    assert.ok(arrivals.every(record=>record.shuffle.start===plannedShuffle),'a delayed frame must not extend the authored300ms shuffle');
    assert.equal(h.objects(object=>['card','presentation-card'].includes(object.userData.kind)&&object.parent.visible).length,3,'each arrival has only one visible physical group');
    h.tick(259);
    const completed=arrivals.map(record=>({position:record.group.position.clone(),rotation:record.group.quaternion.clone(),final:record.finalRecord}));
    h.tick(1);
    for(const entry of completed) {
      assert.ok(entry.final.group.position.distanceTo(entry.position)<.001,'arrival handoff retains the last sampled position');
      assert.ok(entry.final.group.quaternion.angleTo(entry.rotation)<.001,'arrival handoff retains the last sampled rotation');
      assert.ok(entry.final.group.position.distanceTo(entry.final.target.position)<1e-8);
    }
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
    const hands=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand');
    assert.equal(hands.length,3);assert.ok(hands.includes(original),'the old hand uses its original group through shuffle');
    assert.ok(hands.every(object=>object.parent.visible&&!object.userData.record.shuffle));
    assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

test('a drawn card shuffles in its intermediate hand before its later move onto the field',()=>{
  const h=harness(),base=snapshot({hand:1,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const next=snapshot({hand:1,animations:true}),at={player:0,location:8,sequence:3};
    next.players[0].zones.deck.length=39;
    next.players[0].zones.spell=[{code:14558127,...at,position:8}];
    next.events=[{id:1,type:'draw',player:0,count:1,cards:[{code:14558127}]},
      {id:2,type:'shuffle_hand',player:0,count:2},
      {id:3,type:'move',from:{player:0,location:2,sequence:1},to:at,from_position:1,to_position:8,card:{code:14558127}}];
    h.scene.update(next);h.tick(1);
    const face=h.objects(object=>object.userData.kind==='presentation-card')[0],record=face.userData.record,
      handTarget=record.motion.movementStep.target.position.clone();
    assert.equal(record.finalRecord.zone,'spell','the fixture must end on the field after shuffle');
    h.tick(699);
    assert.ok(record.shuffle.to.distanceTo(new Vector3(2,15,30.75))<1e-7,'shuffle uses the current hand anchor rather than the later field target');
    h.tick(299);
    assert.equal(record.motion.movementStep.toZone,'hand');
    assert.ok(record.group.position.distanceTo(handTarget)<.001,'the same physical card finishes its hand shuffle before moving away');
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,1);
    assert.equal(record.finalRecord.group.visible,false,'the future field model stays hidden during hand shuffle');
    h.tick(1);
    assert.equal(record.motion.movementStep.toZone,'spell');
    assert.ok(record.group.position.distanceTo(handTarget)<1e-7,'the following move starts at the completed shuffle pose');
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card')[0],face,'the subsequent move keeps the original travelling group');
    h.tick(400);h.tick(1);
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
    assert.equal(h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='spell'&&object.parent.visible).length,1);
    assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

test('an effect draw completes its face turnover and appeal before the whole hand shuffles',()=>{
  const shown=[],h=harness({onPresentationCard:entry=>shown.push(entry)}),base=snapshot({hand:1,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const next=snapshot({hand:3,animations:true});next.players[0].zones.deck.length=38;
    next.players[0].zones.hand[1].code=14558127;next.players[0].zones.hand[2].code=97268402;
    next.events=[{id:1,type:'draw',player:0,count:2,cards:[{code:14558127},{code:97268402}]},
      {id:2,type:'shuffle_hand',player:0,count:3}];
    h.scene.update(next);assert.equal(shown.length,0,'a snapshot alone cannot display the later drawn card');
    h.tick(1);assert.deepEqual(shown.map(entry=>entry.card.code).sort(),[14558127,97268402]);
    const arrivals=h.objects(object=>object.userData.kind==='presentation-card').map(object=>object.userData.record);
    assert.equal(arrivals.length,2);assert.equal(arrivals[0].motion.start,arrivals[1].motion.start);
    h.tick(698);assert.equal(h.callbacks.sound.filter(([name])=>name==='shuffle_hand').length,0);
    h.tick(1);assert.equal(h.callbacks.sound.filter(([name])=>name==='shuffle_hand').length,1);
    h.tick(150);assert.ok(arrivals.every(record=>Math.abs(record.group.position.x)<1e-7));
    h.tick(151);h.tick(1);assert.equal(h.scene.pendingPresentationDuration,0);
    assert.equal(h.objects(object=>object.userData.kind==='presentation-card').length,0);
    const hands=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand');
    assert.equal(hands.length,3);assert.ok(hands.every(object=>object.parent.visible));
    assert.equal(shown.length,2,'shuffle never reads the private face as a new reveal');
  } finally {h.scene.dispose();}
});

test('a post-shuffle confirmation cannot reveal an old pre-shuffle draw slot',()=>{
  const state=snapshot({hand:2}),events=[{id:1,type:'draw',player:1,count:1},
    {id:2,type:'shuffle_hand',player:1,count:2},
    {id:3,type:'confirm',player:0,count:1,cards:[{at:{player:1,location:2,sequence:1},card:{code:14558127}}]}];
  state.players[1].zones.hand=state.players[0].zones.hand.map(card=>({...card,code:0}));
  const draws=nativeMovementEvents(events,state);
  assert.equal(draws.length,1);assert.equal(draws[0].card,undefined);
});

test('setting a hand card onto the field keeps the native400ms path and exact prior hand anchor',()=>{
  const shown=[],h=harness({onPresentationCard:entry=>shown.push(entry)}),base=snapshot({hand:2,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const record=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.sequence===1)[0].userData.record,
      from=record.group.position.clone(),next=snapshot({hand:1,animations:true}),at={player:0,location:8,sequence:3};
    next.players[0].zones.spell=[{...base.players[0].zones.hand[1],...at,position:8}];
    next.events=[{id:1,type:'move',from:{player:0,location:2,sequence:1},to:at,from_position:1,to_position:8}];
    h.scene.update(next);assert.equal(shown.length,0);h.tick(100);
    assert.equal(record.motion.duration,400);assert.equal(record.motion.arc,40);
    const expected=nativePathPoint(nativeCurvePath(from.toArray(),record.target.position.toArray(),40),1-(1-.25)**2);
    assert.ok(record.group.position.distanceTo(new Vector3(...expected))<1e-7);
    assert.equal(shown[0].card.code,base.players[0].zones.hand[1].code);
    h.tick(301);assert.ok(record.group.position.distanceTo(record.target.position)<1e-7);
    assert.deepEqual(nativeMoveSpec('monster','monster',0,'swap'),{duration:200,height:10,appeal:false});
  } finally {h.scene.dispose();}
});

test('shuffle audio uses the four shipped native move clips with their half-duration overlap',async()=>{
  const manifest=JSON.parse(fs.readFileSync(new URL('../../../clients/web/assets/mac-duel-audio.manifest.json',import.meta.url),'utf8')),
    elements=[],delays=[];
  class FakeAudio {constructor(src){this.src=src;elements.push(this);}addEventListener(){}play(){return Promise.resolve();}pause(){}}
  const audio=createDuelAudio({Audio:FakeAudio,AudioContext:null,fetch:async()=>({ok:true,json:async()=>manifest}),
    setTimeout:(callback,delay)=>{delays.push(delay);callback();}});
  try {
    assert.equal(await audio.play('shuffle_hand',{}),true);
    assert.deepEqual(elements.map(element=>element.src),[1,2,3,4].map(index=>manifest.sounds[`shuffle-${index}`]));
    assert.deepEqual(delays,[1,2,3].map(index=>manifest.items.find(item=>item.event===`shuffle-${index}`).duration*500));
    for(let index=1;index<=4;index++)assert.equal(manifest.items.find(item=>item.event===`shuffle-${index}`).object_name,`SE_CARD_MOVE_0${index}`);
  } finally {audio.dispose();}
});

test('a field placement waits for the preceding native presentation and reports its card only when travel starts',()=>{
  const shown=[],h=harness({onPresentationCard:entry=>shown.push(entry)}),base=snapshot({hand:2,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const record=h.objects(object=>object.userData.kind==='card'&&object.userData.record.card.sequence===1)[0].userData.record,
      from=record.group.position.clone(),next=snapshot({hand:1,animations:true}),at={player:0,location:8,sequence:3};
    next.players[0].zones.spell=[{...base.players[0].zones.hand[1],...at,position:8}];
    next.events=[{id:1,type:'dice',player:0,results:[2]},
      {id:2,type:'move',from:{player:0,location:2,sequence:1},to:at,from_position:1,to_position:8}];
    h.scene.update(next);h.tick(1);
    assert.equal(record.motion.start,3000);assert.equal(shown.length,0);
    assert.ok(record.group.position.distanceTo(from)<1e-7);
    h.tick(1999);assert.equal(shown.length,1);assert.equal(shown[0].event.id,2);
    h.tick(401);assert.ok(record.group.position.distanceTo(record.target.position)<1e-7);
  } finally {h.scene.dispose();}
});

test('setting a card uses the shipped native prefab and sound without adding a wait before the next event',()=>{
  const h=harness(),base=snapshot({hand:2,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const next=snapshot({hand:1,animations:true}),at={player:0,location:8,sequence:3};
    next.players[0].zones.spell=[{...base.players[0].zones.hand[1],...at,position:8}];
    next.events=[{id:1,type:'move',from:{player:0,location:2,sequence:1},to:at,from_position:1,to_position:8},
      {id:2,type:'set',at,position:8},{id:3,type:'targets',targets:[at]}];
    h.scene.update(next);h.tick(400);
    const effect=h.objects(object=>object.userData.effectPrefab==='fxp_som_mgctrpfld_001')[0];
    assert.ok(effect);assert.equal(effect.userData.family,'Set');
    const spec=nativeSetSpec();assert.equal(spec.duration,0);assert.equal(spec.lifetime,3000);
    assert.equal(spec.layers.length,3);assert.ok(spec.layers.every(layer=>layer.texture));
    assert.ok(spec.layers.flatMap(layer=>nativeSummonLayerPose(layer,200).color).every(Number.isFinite));
    assert.equal(h.callbacks.sound.filter(([name])=>name==='land-mt-set').length,1);
    assert.equal(h.objects(object=>object.userData.presentationEventId===2&&object.geometry?.type==='RingGeometry').length,0);
    h.tick(1);assert.equal(h.scene.pendingPublicEventCount,0,'the next target starts without the former200ms set delay');
    h.tick(3000);assert.equal(h.objects(object=>object.userData.effectPrefab==='fxp_som_mgctrpfld_001').length,0);
    const manifest=JSON.parse(fs.readFileSync(new URL('../../../clients/web/assets/mac-duel-audio.manifest.json',import.meta.url),'utf8'));
    assert.equal(manifest.items.find(item=>item.event==='land-mt-set').object_name,'SE_LAND_MT_SET');
  } finally {h.scene.dispose();}
});
