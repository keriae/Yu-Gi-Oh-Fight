import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';
import {cardPose} from '../../../clients/web/duel-scene.js';

const ref=(location,sequence=0,player=0)=>({player,location,sequence}),
  move=(id,from,to,card)=>({id,type:'move',from,to,from_position:1,to_position:1,card}),
  ghosts=h=>h.objects(object=>object.userData.kind==='presentation-card').map(object=>object.userData.record),
  cues=h=>h.objects(object=>object.userData.kind==='native-pile-timeline'),
  visible=node=>{for(let current=node;current;current=current.parent)if(!current.visible)return false;return true;};

test('grave recovery renders the original583ms source dummy before owner travel and waits through the700ms arrival',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),card={code:89631139,position:1,...ref(16)};
  base.players[0].zones.grave=[card];h.scene.update(base);h.tick(1000);
  const next=snapshot({hand:0,animations:true});next.players[0].zones.hand=[{...card,location:2}];next.players[0].zones.grave=[];
  next.events=[move(1,ref(16),ref(2),card)];
  try {
    h.scene.update(next);h.tick(200);const record=ghosts(h)[0],source=cues(h)[0];
    assert.equal(record.motion.nativeTimeline.prelude,35000/60);assert.equal(record.group.visible,false);
    assert.equal(source.name,'DuelFromGrave01');assert.equal(visible(source),true);
    assert.ok(Math.abs(source.position.x-cardPose(0,'grave',0).position[0])<1e-9);
    assert.ok(h.scene.pendingPresentationDuration>1000,'the native prelude cannot acknowledge the recovery as complete');
    assert.equal(h.callbacks.sound.filter(([name])=>name==='move').length,0);
    h.tick(384);assert.equal(record.group.visible,true);assert.equal(cues(h).length,0);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='move').length,1);
    h.tick(698);assert.ok(h.scene.pendingPresentationDuration>0);
    h.tick(2);assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(ghosts(h).length,0);
  } finally {h.scene.dispose();}
});

test('field sends hide the real card at travel end, play the original500ms target dummy and finish only after its tail',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),card=base.players[0].zones.monster[0];h.scene.update(base);h.tick(1000);
  const next=snapshot({hand:0,animations:true});next.players[0].zones.grave=[{...card,location:16}];next.events=[move(1,ref(4),ref(16),card)];
  try {
    h.scene.update(next);h.tick(399);const record=ghosts(h)[0];assert.equal(record.group.visible,true);
    assert.equal(cues(h)[0].visible,false);
    h.tick(1);const target=cues(h)[0];assert.equal(record.group.visible,false);assert.equal(target.visible,true);
    assert.equal(target.name,'DuelToGrave01');assert.equal(record.motion.nativeTimeline.tail,500);
    assert.ok(target.position.distanceTo(record.target.position)<1e-9,'the original dummy uses the native target pile anchor');
    h.tick(499);assert.ok(h.scene.pendingPresentationDuration>0);
    h.tick(1);assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(cues(h).length,0);assert.equal(ghosts(h).length,0);
  } finally {h.scene.dispose();}
});

test('consecutive grave sends overlap their native motion and use the concurrent dummy family without serial delays',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),codes=[89631139,14558127,97268402],cards=codes.map((code,sequence)=>({code,position:1,...ref(4,sequence)}));
  base.players[0].zones.monster=cards;h.scene.update(base);h.tick(1000);
  const next=snapshot({hand:0,animations:true});next.players[0].zones.grave=cards.map((card,sequence)=>({...card,location:16,sequence}));next.events=cards.map((card,index)=>move(index+1,ref(4,index),ref(16,index),card));
  try {
    h.scene.update(next);h.tick(1);assert.equal(ghosts(h).length,3);
    assert.deepEqual(ghosts(h).map(record=>record.motion.start),[1000,1000,1000]);
    assert.deepEqual(cues(h).map(cue=>cue.name).sort(),['DuelToGrave01','DuelToGrave02','DuelToGrave03']);
    h.tick(399);assert.ok(cues(h).every(visible));assert.ok(ghosts(h).every(record=>!record.group.visible));
    h.tick(500);assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(cues(h).length,0);
  } finally {h.scene.dispose();}
});

test('matching returns to deck wait150ms before each overlapped dispatch and preserve native source preludes',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),cards=[89631139,14558127,97268402].map((code,sequence)=>({code,position:1,...ref(16,sequence)}));
  base.players[0].zones.grave=cards;h.scene.update(base);h.tick(1000);
  const next=snapshot({hand:0,animations:true});next.players[0].zones.deck.push({code:0},{code:0},{code:0});next.players[0].zones.grave=[];
  next.events=cards.map((card,index)=>move(index+1,ref(16,0),ref(1,0),card));
  try {
    h.scene.update(next);h.tick(149);assert.ok(cues(h).every(cue=>!cue.visible));
    const records=ghosts(h);assert.deepEqual(records.map(record=>record.motion.start),[1150,1300,1300]);
    h.tick(1);assert.equal(cues(h).filter(visible).length,1);
    h.tick(150);assert.equal(cues(h).filter(visible).length,3);
    assert.ok(records.every(record=>record.motion.nativeTimeline.prelude===35000/60));
    h.tick(982);assert.ok(h.scene.pendingPresentationDuration>0);
    h.tick(2);assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(ghosts(h).length,0);
  } finally {h.scene.dispose();}
});

test('same-pile and overlay-to-extra rule relocations have no model motion and a seek releases native pile resources',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),card={code:14558127,position:1,...ref(16)};
  base.players[0].zones.grave=[card,{code:97268402,position:1,...ref(16,1)}];h.scene.update(base);h.tick(1000);
  try {
    const next=structuredClone(base);next.revision=1;next.players[0].zones.grave.reverse().forEach((card,index)=>card.sequence=index);
    next.events=[move(1,ref(16),ref(16,1),card),{...move(2,ref(4),ref(64,15),{code:89631139}),from_overlay:true,reason:0x400}];
    h.scene.update(next);h.tick(1);assert.equal(ghosts(h).length,0);assert.equal(cues(h).length,0);assert.equal(h.scene.pendingPresentationDuration,0);
    const sent=structuredClone(next),monster=sent.players[0].zones.monster[0];sent.revision=2;sent.players[0].zones.monster=[];
    sent.players[0].zones.grave.push({...monster,location:16,sequence:2});sent.events.push(move(3,ref(4),ref(16,2),monster));
    h.scene.update(sent);h.tick(400);assert.equal(cues(h).length,1);assert.ok(h.scene.pendingPresentationDuration>0);
    h.scene.update(sent,{seek:true});h.tick(1);assert.equal(cues(h).length,0);assert.equal(ghosts(h).length,0);assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});
