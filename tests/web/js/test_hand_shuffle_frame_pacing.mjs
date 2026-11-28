/** Live SHUFFLE_HAND descriptors keep native physical slots and GPU resources. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const A=89631139,B=14558127,C=97268402;
const handModels=h=>h.objects(object=>['card','presentation-card'].includes(object.userData.kind)
  && object.userData.record.zone==='hand').map(object=>object.userData.record)
  .sort((a,b)=>a.card.sequence-b.card.sequence);
const ghosts=h=>h.objects(object=>object.userData.kind==='presentation-card');
const visibleModels=h=>h.objects(object=>['card','presentation-card'].includes(object.userData.kind))
  .map(object=>object.userData.record).filter(record=>record.group.visible&&!record.presentationHidden);
const faceURL=(h,record)=>h.requests.find(request=>request.texture===record.material.map)?.url;
const card=(code,sequence,owner)=>({code,sequence,player:owner,location:2,position:code?5:10});

function fixture(codes,{owner=0,viewer=0,publicHand=true}={}) {
  const h=harness({playerId:'observer'}),base=snapshot({hand:0,viewer,animations:true});
  base.revision=1;base.spectator=true;
  base.players[owner].zones.hand=codes.map((code,sequence)=>card(code,sequence,owner));
  if(!publicHand)for(const value of base.players[owner].zones.hand)if(value.code)value.position=1;
  h.scene.update(base);
  for(const request of h.requests)request.finish();
  h.tick(1000);
  return {h,base,owner,before:handModels(h)};
}
function shuffled(base,owner,codes,id=1) {
  const next=structuredClone(base);next.revision=base.revision+1;
  next.players[owner].zones.hand=codes.map((code,sequence)=>({...card(code,sequence,owner),
    position:code?(base.players[owner].zones.hand[sequence]?.position??5):10}));
  next.events=[{id,type:'shuffle_hand',native_message:33,player:owner,count:codes.length,
    cards:next.players[owner].zones.hand}];
  return next;
}
function assertPhysicalSlots(h,before,label) {
  const current=handModels(h);
  assert.equal(ghosts(h).length,0,`${label}: a pure shuffle does not allocate travelling copies`);
  assert.equal(current.length,before.length,`${label}: exactly one model exists for each native hand slot`);
  for(const [sequence,record] of current.entries()) {
    assert.equal(record.group,before[sequence].group,`${label}: slot ${sequence} retains its physical group`);
    assert.equal(record.material,before[sequence].material,`${label}: slot ${sequence} retains its front material`);
    assert.equal(record.backMaterial,before[sequence].backMaterial,`${label}: slot ${sequence} retains its sleeve material`);
  }
}
function assertFinalSlots(h,codes) {
  const current=handModels(h);
  assert.deepEqual(current.map(record=>record.card.code),codes);
  for(const record of current) {
    assert.ok(record.group.visible,'the native physical card remains visible');
    assert.ok(record.group.position.distanceTo(record.target.position)<1e-7,'shuffle reaches the final hand position');
    assert.ok(record.group.quaternion.angleTo(record.target.quaternion)<1e-6,'shuffle reaches the final hand rotation');
    assert.equal(Boolean(record.handShufflePending),false,'the completed shuffle releases its pending pose');
  }
  assert.equal(h.scene.pendingPresentationDuration,0,'the completed shuffle releases input');
}

for(const {name,codes,nextCodes} of [
  {name:'distinct',codes:[A,B,C],nextCodes:[C,A,B]},
  {name:'duplicate',codes:[A,A,B],nextCodes:[B,A,A]},
  {name:'private',codes:[0,0,0],nextCodes:[0,0,0]},
])for(const owner of [0,1])for(const viewer of [0,1]) {
  test(`full native ${name} hand descriptors reuse physical slots for owner ${owner}, viewer ${viewer}`,()=>{
    const {h,base,before}=fixture(codes,{owner,viewer}),oldFaces=before.map(record=>record.material.map);
    try {
      const next=shuffled(base,owner,nextCodes);h.scene.update(next);h.tick(0);
      assertPhysicalSlots(h,before,'shuffle starts');
      assert.deepEqual(handModels(h).map(record=>record.card.code),nextCodes,'native interaction identity is authoritative immediately');
      for(let elapsed=0;elapsed<139;) {
        const step=Math.min(16,139-elapsed);h.tick(step);elapsed+=step;
        assertPhysicalSlots(h,before,`${elapsed}ms`);
        assert.deepEqual(handModels(h).map(record=>record.material.map),oldFaces,'old fronts remain until native 140ms preload');
      }
      const positions=handModels(h).map(record=>record.group.position.clone());
      h.tick(1);
      for(const [sequence,record] of handModels(h).entries()) {
        const expected=nextCodes[sequence]?h.requests.find(request=>request.url===`/card-image/${nextCodes[sequence]}?width=352`)?.texture:oldFaces[sequence];
        assert.ok(expected,'the face uses only the message-authorized card texture');
        assert.equal(record.material.map,expected,'the native 140ms refresh updates the existing material');
        assert.ok(record.group.position.distanceTo(positions[sequence])<1,'face refresh cannot restart the gathering motion');
      }
      h.tick(160);assertPhysicalSlots(h,before,'shuffle completes');assertFinalSlots(h,nextCodes);
      if(name==='private')assert.equal(h.requests.some(request=>/^\/card-image\/\d/.test(request.url)),false,'private descriptors never request hidden artwork');
    } finally {h.scene.dispose();}
  });
}

test('repeated authoritative polls retain the in-place shuffle timeline and GPU bindings',()=>{
  const {h,base,before}=fixture([A,B,C]),next=shuffled(base,0,[B,C,A]);
  try {
    h.scene.update(next);h.tick(75);
    const position=before.map(record=>record.group.position.clone()),rotation=before.map(record=>record.group.quaternion.clone());
    for(let poll=0;poll<4;poll++){h.scene.update(next);h.tick(0);assertPhysicalSlots(h,before,'repeated snapshot');}
    for(const [index,record] of before.entries()) {
      assert.ok(record.group.position.distanceTo(position[index])<1e-7,'a poll cannot rewind the motion');
      assert.ok(record.group.quaternion.angleTo(rotation[index])<1e-6,'a poll cannot rewind the fan rotation');
    }
    h.tick(225);assertFinalSlots(h,[B,C,A]);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='shuffle_hand').length,1,'a repeated event does not replay audio');
  } finally {h.scene.dispose();}
});

test('consecutive completed native shuffles keep the same hand slots through both permutations',()=>{
  const {h,base,before}=fixture([A,A,B]);
  try {
    const first=shuffled(base,0,[B,A,A]);h.scene.update(first);h.tick(300);
    assertPhysicalSlots(h,before,'first shuffle');assertFinalSlots(h,[B,A,A]);
    const second=shuffled(first,0,[A,B,A],2);h.scene.update(second);h.tick(0);
    assertPhysicalSlots(h,before,'second shuffle starts');h.tick(300);
    assertPhysicalSlots(h,before,'second shuffle completes');assertFinalSlots(h,[A,B,A]);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='shuffle_hand').length,2);
  } finally {h.scene.dispose();}
});

function assertDisplayedHand(actual,reference,label) {
  // The authoritative model may already belong to the field while its
  // earlier shuffle is still displayed. Compare its animation-time slots.
  const slot=record=>record.shuffle?.textureCard.sequence??record.motion?.movementStep?.fromCard.sequence??record.card.sequence,
    displayed=h=>visibleModels(h).filter(record=>record.zone==='hand'||record.shuffle).sort((a,b)=>slot(a)-slot(b)),
    shown=displayed(actual),expected=displayed(reference);
  assert.equal(shown.length,expected.length,`${label}: one displayed card remains for each physical hand slot`);
  for(const [sequence,record] of shown.entries()) {
    assert.ok(record.group.position.distanceTo(expected[sequence].group.position)<1e-7,`${label}: slot ${sequence} keeps moving on the already running shuffle`);
    assert.ok(record.group.quaternion.angleTo(expected[sequence].group.quaternion)<1e-6,`${label}: slot ${sequence} retains the current fan/turn animation`);
    assert.equal(faceURL(actual,record),faceURL(reference,expected[sequence]),`${label}: a future event cannot replace the running shuffle's face`);
  }
}

for(const viewer of [0,1]) {
  test(`an early second full-descriptor shuffle preserves the first animation and both native texture gates (viewer ${viewer})`,()=>{
    const raced=fixture([A,B,C],{viewer}),control=fixture([A,B,C],{viewer}),first=shuffled(raced.base,0,[B,C,A]),reference=shuffled(control.base,0,[B,C,A]);
    try {
      raced.h.scene.update(first);control.h.scene.update(reference);
      raced.h.tick(100);control.h.tick(100);
      const second=shuffled(first,0,[C,A,B],2);
      raced.h.scene.update(second);raced.h.tick(0);
      assertDisplayedHand(raced.h,control.h,'100ms handoff');
      let elapsed=100;
      for(const at of [125,139,140,150,225,299]) {
        raced.h.tick(at-elapsed);control.h.tick(at-elapsed);elapsed=at;
        assertDisplayedHand(raced.h,control.h,`${at}ms first shuffle`);
      }
      raced.h.tick(1);control.h.tick(1);
      control.h.scene.update(shuffled(reference,0,[C,A,B],2));control.h.tick(0);
      assertDisplayedHand(raced.h,control.h,'300ms second shuffle begins');
      elapsed=0;
      for(const at of [25,139,140,150,225,299,300]) {
        raced.h.tick(at-elapsed);control.h.tick(at-elapsed);elapsed=at;
        assertDisplayedHand(raced.h,control.h,`${at}ms second shuffle`);
      }
      assertFinalSlots(raced.h,[C,A,B]);
      assert.equal(raced.h.callbacks.sound.filter(([name])=>name==='shuffle_hand').length,2);
    } finally {raced.h.scene.dispose();control.h.scene.dispose();}
  });
}

test('an unrelated authoritative revision cannot restart an active in-place shuffle',()=>{
  const raced=fixture([A,B,C]),control=fixture([A,B,C]),first=shuffled(raced.base,0,[B,C,A]),reference=shuffled(control.base,0,[B,C,A]);
  try {
    raced.h.scene.update(first);control.h.scene.update(reference);
    raced.h.tick(100);control.h.tick(100);
    raced.h.scene.update({...first,revision:first.revision+1,phase:'准备阶段',phase_code:2,
      events:[...first.events,{id:2,type:'phase',player:1,phase_code:2}]});raced.h.tick(0);
    assertPhysicalSlots(raced.h,raced.before,'unrelated revision');
    let elapsed=100;
    for(const at of [125,139,140,225,300]) {
      raced.h.tick(at-elapsed);control.h.tick(at-elapsed);elapsed=at;
      assertDisplayedHand(raced.h,control.h,`${at}ms after unrelated revision`);
    }
    assertFinalSlots(raced.h,[B,C,A]);
    assert.equal(raced.h.callbacks.sound.filter(([name])=>name==='shuffle_hand').length,1);
  } finally {raced.h.scene.dispose();control.h.scene.dispose();}
});

function departure(base,id=2) {
  const next=structuredClone(base);next.revision=base.revision+1;
  const departing=next.players[0].zones.hand.shift();
  next.players[0].zones.hand.forEach((value,sequence)=>value.sequence=sequence);
  next.players[0].zones.monster=[{...departing,sequence:0,location:4,position:1}];
  next.events=[{id,type:'move',native_message:50,
    from:{player:0,location:2,sequence:0},to:{player:0,location:4,sequence:0},
    from_position:departing.position,to_position:1,reason:0,card:{...departing},
    ...((departing.position&5)===5?{from_public_hand:true}:{})}];
  return next;
}
for(const publicHand of [false,true])test(`a ${publicHand?'public':'private'} hand departure received during an in-place shuffle starts from its completed native pose`,()=>{
  const raced=fixture([A,B,C],{publicHand}),control=fixture([A,B,C],{publicHand}),first=shuffled(raced.base,0,[C,A,B]),reference=shuffled(control.base,0,[C,A,B]);
  try {
    raced.h.scene.update(first);control.h.scene.update(reference);
    raced.h.tick(100);control.h.tick(100);
    raced.h.scene.update(departure(first));raced.h.tick(0);
    assertDisplayedHand(raced.h,control.h,'departure arrives at 100ms');
    let elapsed=100;
    for(const at of [125,140,225,299]) {
      raced.h.tick(at-elapsed);control.h.tick(at-elapsed);elapsed=at;
      assertDisplayedHand(raced.h,control.h,`${at}ms preceding shuffle`);
    }
    raced.h.tick(1);control.h.tick(1);
    control.h.scene.update(departure(reference));control.h.tick(0);
    elapsed=0;
    for(const at of [0,25,50,200,400]) {
      raced.h.tick(at-elapsed);control.h.tick(at-elapsed);elapsed=at;
      const shown=visibleModels(raced.h).find(record=>record.card.code===C),expected=visibleModels(control.h).find(record=>record.card.code===C);
      assert.ok(shown&&expected,'the departing physical card is visible');
      assert.ok(shown.group.position.distanceTo(expected.group.position)<1e-7,`${at}ms departure: movement starts from the completed shuffle anchor`);
      assert.ok(shown.group.quaternion.angleTo(expected.group.quaternion)<1e-6,`${at}ms departure: movement retains the completed shuffle orientation`);
    }
    raced.h.tick(1000);assert.equal(raced.h.scene.pendingPresentationDuration,0);
  } finally {raced.h.scene.dispose();control.h.scene.dispose();}
});
