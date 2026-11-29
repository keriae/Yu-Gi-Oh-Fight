import test from 'node:test';
import assert from 'node:assert/strict';
import * as motion from '../../../clients/web/duel-native-motion.js';
import {nativeChainPlaybackDuration,nativeChainResolveSpec,nativeChainStackSpec} from '../../../clients/web/native-chain-resolve.js';
import {createDuelPresentationClock,DEFAULT_DUEL_PRESENTATION_SPEED} from '../../../clients/web/duel-presentation-sync.js';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const records=h=>h.objects(object=>['card','presentation-card'].includes(object.userData.kind)).map(object=>object.userData.record);
const overlays=h=>h.objects(object=>['native-chain-stack','native-chain-resolve'].includes(object.userData.kind));
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);
const ref=(player,location=4,sequence=0)=>({player,location,sequence});

test('effect acceleration shortens card cues while preserving native movement, confirmation and summon timings',()=>{
  assert.equal(motion.NATIVE_EFFECT_PLAYBACK_SPEED,2);
  assert.equal(motion.nativeActivationDuration(),550);
  assert.equal(motion.nativeActivationDuration(true),500);
  assert.equal(motion.nativeMoveSpec('hand','monster',0).duration,400);
  assert.equal(motion.nativeMoveSpec('deck','hand',0,'draw').duration,500);
  assert.equal(motion.nativeConfirmPose('hand',0).duration,1000);
  assert.equal(motion.nativeSummonLandingSpec({level:4},'normal').duration,1000);
  close(nativeChainPlaybackDuration(nativeChainStackSpec({number:2}).duration),1433.333333/2.2*1.5);
  close(nativeChainPlaybackDuration(nativeChainResolveSpec({number:1,chain_count:2}).duration),950/2.2*1.5);
});

for(const owner of [0,1])test(`player ${owner}'s effect rises, darkens and returns completely within 550ms`,()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),at=ref(owner,8),card={code:83764718,position:1,...at};
  base.players[owner].zones.spell=[card];
  try {
    h.scene.update(base);h.tick(1000);
    h.scene.update({...base,revision:1,events:[{id:1,type:'chain',number:1,at,card},
      {id:2,type:'chain_chained',number:1,at,card}]});h.tick(0);
    const record=records(h).find(record=>record.card.code===card.code),ground=record.target.position.y;
    assert.equal(record.activation.duration,550);
    h.tick(50);close(record.group.position.y,ground+8.75);
    h.tick(50);close(record.group.position.y,ground+10);
    h.tick(50);const backdrop=h.objects(object=>object.userData.kind==='activation-backdrop')[0];
    assert.equal(backdrop.visible,true);close(backdrop.material.opacity,.75);
    h.tick(300);close(record.group.position.y,ground+11);
    h.tick(99);assert.ok(record.activation);assert.equal(h.scene.pendingPublicEventCount,1);
    h.tick(1);assert.equal(record.activation,null);assert.equal(backdrop.visible,false);
    close(record.group.position.y,ground);close(record.group.scale.x,record.target.scale);
    assert.equal(h.scene.pendingPublicEventCount,0);assert.equal(h.scene.pendingPresentationDuration,0);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='activate').length,1);
  } finally {h.scene.dispose();}
});

test('effect activation releases its cost movement at 550ms and CHAINED waits for the unchanged grave travel',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),at=ref(0),to=ref(0,16),card={...base.players[0].zones.monster[0],...at};
  try {
    h.scene.update(base);h.tick(1000);
    const links=[{number:1,controller:1,at:ref(1),card:{code:14558127}},
      {number:2,controller:0,at:to,card}],next=structuredClone(base);
    next.revision=1;next.players[0].zones.monster=[];next.players[0].zones.grave=[{...card,...to}];
    next.events=[{id:1,type:'chain',number:2,at,card},
      {id:2,type:'move',from:at,to,from_position:1,to_position:1,card:{...card,...to}},
      {id:3,type:'chain_chained',number:2,at:to,card,links}];
    h.scene.update(next);h.tick(0);h.tick(549);
    const record=records(h).find(record=>record.card.code===card.code&&record.face.userData.kind==='presentation-card');
    assert.ok(record.activation);assert.equal(record.motion.start,1550,'the cost movement is scheduled after the faster activation');
    h.tick(1);assert.equal(record.activation,null);assert.equal(record.motion.movementStep.event.id,2);
    assert.equal(record.motion.duration,400);assert.equal(overlays(h).length,0);
    h.tick(899);assert.equal(overlays(h).length,0,'400ms travel plus500ms grave tail remains intact');
    h.tick(1);assert.equal(overlays(h)[0].userData.kind,'native-chain-stack');
    const wait=nativeChainPlaybackDuration(nativeChainStackSpec(next.events[2]).duration);
    h.tick(wait-.01);assert.equal(overlays(h).length,1);
    h.tick(.02);assert.equal(overlays(h).length,0);assert.equal(h.scene.pendingPresentationDuration,0);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='activate').length,1);
  } finally {h.scene.dispose();}
});

for(const owner of [0,1])test(`player ${owner}'s effect negation finishes in 500ms and a repeat adds no wait or sound`,()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),at=ref(owner,16),card={code:14558127,position:1,...at};
  base.players[owner].zones.grave=[card];
  try {
    h.scene.update(base);h.tick(1000);
    h.scene.update({...base,revision:1,events:[{id:1,type:'chain_negated',number:1,at,card},
      {id:2,type:'chain_negated',number:1,at,card,repeated:true},{id:3,type:'chain_end'}]});h.tick(0);
    const record=records(h).find(record=>record.transientActivation);
    assert.equal(record.activation.duration,500);h.tick(50);assert.equal(record.monochrome.value,1);
    assert.equal(h.objects(object=>object.userData.kind==='native-effect-negated').length,2);
    h.tick(449);assert.ok(record.activation);h.tick(1);
    assert.equal(records(h).some(record=>record.transientActivation),false);
    assert.equal(h.objects(object=>object.userData.kind==='native-effect-negated').length,0);
    assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(h.scene.pendingPublicEventCount,0);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='SE_EFFECT_INVALID').length,1);
  } finally {h.scene.dispose();}
});

test('a multi-link resolve finishes its faster director before the500ms negation and next effect draw',()=>{
  const h=harness(),base=snapshot({hand:0,monster:true,animations:true}),at=ref(0),card=base.players[0].zones.monster[0],
    links=[{number:1,controller:1,at:ref(1),card:{code:14558127}},{number:2,controller:0,at,card}];
  try {
    h.scene.update(base);h.tick(1000);const next=structuredClone(base);
    next.revision=1;next.players[0].zones.hand=[{code:89631139,position:1,location:2,sequence:0}];next.players[0].zones.deck.length--;
    next.events=[{id:1,type:'chain_resolving',number:2,chain_count:2,at,card,links,
      resolving_negation:true,card_changed:false,activation_negated:false,disabled_in_chain:false},
      {id:2,type:'draw',player:0,count:1,cards:[{code:89631139}]},{id:3,type:'chain_end'}];
    h.scene.update(next);h.tick(0);const wait=nativeChainPlaybackDuration(nativeChainResolveSpec(next.events[0]).duration);
    h.tick(wait-.01);assert.equal(overlays(h).length,1);
    assert.equal(records(h).find(record=>record.zone==='monster')?.activation,undefined);
    h.tick(.02);assert.equal(overlays(h).length,0);
    assert.equal(records(h).find(record=>record.zone==='monster').activation.negated,true);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,0);
    h.tick(499.98);assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,0);
    h.tick(.02);assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,1);
    h.tick(700.01);assert.equal(h.scene.pendingPresentationDuration,0);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='SE_EFFECT_INVALID').length,1);
  } finally {h.scene.dispose();}
});

test('the default1.5 presentation clock composes with effect acceleration and speed changes keep the exact current pose',()=>{
  let wall=0;const clock=createDuelPresentationClock({now:()=>wall,setTimeout:()=>1,clearTimeout(){}});
  clock.setSpeed(DEFAULT_DUEL_PRESENTATION_SPEED);const h=harness({presentationClock:clock}),tick=delta=>{wall+=delta;h.tick(delta);},
    base=snapshot({hand:0,monster:true,animations:true}),at=ref(0),card=base.players[0].zones.monster[0];
  try {
    h.scene.update(base);tick(1000);h.scene.update({...base,revision:1,events:[{id:1,type:'chain',number:1,at,card}]});tick(0);
    tick(100);const record=records(h).find(record=>record.zone==='monster'),position=record.group.position.clone();
    clock.setSpeed(DEFAULT_DUEL_PRESENTATION_SPEED*2);tick(0);assert.ok(record.group.position.distanceTo(position)<1e-9);
    tick((550-150)/clock.speed-1);assert.ok(record.activation);tick(1.001);
    assert.equal(record.activation,null);assert.equal(h.scene.pendingPresentationDuration,0);
    assert.equal(clock.speed,3);
  } finally {h.scene.dispose();clock.dispose();}
});
