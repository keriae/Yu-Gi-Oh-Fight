import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

const phases=count=>Array.from({length:count},(_,index)=>({id:index+1,type:'phase',phase_code:4}));

test('a long zero-wait FIFO drains in bounded batches and cannot release input before its last message',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),events=phases(1200);
  try {
    h.scene.update(base);h.tick(1000);h.scene.update({...base,revision:1,events});
    let remaining=events.length,frames=0;
    while(remaining) {
      h.tick(1000/15);frames++;remaining=Math.max(0,remaining-64);
      assert.equal(h.scene.pendingPublicEventCount,remaining,'every descriptor remains until its own bounded batch runs');
      assert.equal(h.scene.pendingPresentationDuration,remaining?1:0,'pending zero-wait messages still block input and presentation ACK');
    }
    assert.equal(frames,19);
    h.scene.update({...base,revision:2,events});h.tick(0);
    assert.equal(h.scene.pendingPublicEventCount,0,'a later snapshot must not replay completed event IDs');
  } finally {h.scene.dispose();}
});

test('zero-wait messages start the following animation in the same frame but do not skip a second expired animation',()=>{
  const h=harness(),base=snapshot({hand:1,animations:true});
  base.players[1].zones.hand=[{code:0,location:2,sequence:0,position:10}];
  try {
    h.scene.update(base);h.tick(1000);
    h.scene.update({...base,revision:1,events:[...phases(3),
      {id:4,type:'shuffle_hand',player:0,count:1},
      {id:5,type:'shuffle_hand',player:1,count:1},
      {id:6,type:'phase',phase_code:8},
    ]});
    h.tick(1000);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='shuffle_hand').length,1,
      'even an expired positive-wait animation gets its own frame');
    assert.equal(h.scene.pendingPublicEventCount,2);
    assert.ok(h.scene.pendingPresentationDuration>0);
    h.tick(0);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='shuffle_hand').length,2);
    assert.equal(h.scene.pendingPublicEventCount,1,'one positive-wait animation per frame avoids a sound/resource burst');
    assert.equal(h.scene.pendingPresentationDuration,1);
    h.tick(0);assert.equal(h.scene.pendingPublicEventCount,0);assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

test('zero-wait bookkeeping respects a preceding native MOVE boundary',()=>{
  const h=harness(),base=snapshot({hand:1,animations:true}),at={player:0,location:8,sequence:0};
  try {
    h.scene.update(base);h.tick(1000);
    const next=snapshot({hand:0,animations:true}),card={...base.players[0].zones.hand[0],...at};
    next.revision=1;next.players[0].zones.spell=[card];
    next.events=[{id:1,type:'move',from:{player:0,location:2,sequence:0},to:at,
      from_position:1,to_position:1,card},
      {id:2,type:'phase',phase_code:4},{id:3,type:'set',at,card}];
    h.scene.update(next);h.tick(0);
    assert.equal(h.scene.pendingPublicEventCount,2);
    assert.equal(h.callbacks.sound.some(([name])=>name==='land-mt-set'),false);
    h.tick(399);assert.equal(h.scene.pendingPublicEventCount,2);
    h.tick(1);assert.equal(h.scene.pendingPublicEventCount,0);assert.equal(h.scene.pendingPresentationDuration,0);
    assert.equal(h.callbacks.sound.filter(([name])=>name==='land-mt-set').length,1);
  } finally {h.scene.dispose();}
});

test('a zero-wait confirm list is a real blocker until the reader closes',()=>{
  let busy=true;
  const opened=[],h=harness({onConfirmCards:event=>opened.push(event),isConfirmCardsBusy:()=>busy}),
    base=snapshot({hand:1,animations:true});
  try {
    h.scene.update(base);h.tick(1000);
    const confirm={id:2,type:'confirm',native_message:31,count:21,list_only:true,cards:Array.from({length:21},()=>({
      card:{code:89631139},at:{player:0,location:2,sequence:0}}))};
    h.scene.update({...base,revision:1,events:[phases(1)[0],confirm,{id:3,type:'phase',phase_code:8}]});
    h.tick(0);assert.equal(opened.length,1);assert.equal(h.scene.pendingPublicEventCount,1);
    assert.equal(h.scene.pendingPresentationDuration,1);
    h.tick(1000);assert.equal(h.scene.pendingPublicEventCount,1);
    busy=false;h.tick(0);
    assert.equal(h.scene.pendingPublicEventCount,0);assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});

test('bounded zero-wait playback respects the existing live effect pool',()=>{
  const h=harness(),base=snapshot({hand:0,animations:true}),at={player:0,location:8,sequence:0};
  try {
    h.scene.update(base);h.tick(1000);
    h.scene.update({...base,revision:1,events:Array.from({length:70},(_,index)=>({id:index+1,type:'set',at}))});
    h.tick(0);
    const effects=()=>h.objects(object=>object.userData.kind==='native-summon-landing'&&object.userData.family==='Set');
    assert.equal(effects().length,64);assert.equal(h.scene.pendingPublicEventCount,6);
    assert.equal(h.scene.pendingPresentationDuration,1,'pool pressure cannot acknowledge unplayed messages');
    h.tick(3000);assert.equal(h.scene.pendingPublicEventCount,6);assert.equal(effects().length,0);
    h.tick(0);assert.equal(effects().length,6);assert.equal(h.scene.pendingPublicEventCount,0);
    assert.equal(h.scene.pendingPresentationDuration,0,'nonblocking particles can outlive the completed message queue');
    assert.equal(h.callbacks.sound.filter(([name])=>name==='land-mt-set').length,70);
  } finally {h.scene.dispose();}
});

test('Stop keeps zero-wait messages queued and resume drains them without discarding descriptors',()=>{
  let now=0;
  const clock={paused:false,speed:1,now:()=>now},h=harness({presentationClock:clock}),
    base=snapshot({hand:0,animations:true});
  try {
    h.scene.update(base);now=1000;h.tick(1000);clock.paused=true;
    h.scene.update({...base,revision:1,events:phases(10)});now=3000;h.tick(2000);
    assert.equal(h.scene.pendingPublicEventCount,10);assert.equal(h.scene.pendingPresentationDuration,1);
    clock.paused=false;h.tick(0);
    assert.equal(h.scene.pendingPublicEventCount,0);assert.equal(h.scene.pendingPresentationDuration,0);
  } finally {h.scene.dispose();}
});
