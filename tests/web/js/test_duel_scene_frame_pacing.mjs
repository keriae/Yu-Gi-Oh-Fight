import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,snapshot} from './helpers/duel-scene-harness.mjs';

function renderTick(h,delta) {
  const before=h.renderer.scenes.length;
  h.tick(delta);
  return h.renderer.scenes.length>before;
}
function renderedFrames(h,refresh,seconds) {
  let count=0;
  for(let frame=0;frame<refresh*seconds;frame++)count+=Number(renderTick(h,1000/refresh));
  return count;
}

for(const refresh of [60,75,90,120,144])for(const cap of [30,45,60,120]) {
  test(`duel renderer delivers ${Math.min(refresh,cap)} FPS on a ${refresh} Hz display with cap ${cap}`,()=>{
    const h=harness(),state=snapshot();state.frame_limit=cap;
    try {
      h.scene.update(state);assert.equal(renderTick(h,0),true);
      assert.equal(renderedFrames(h,refresh,2),2*Math.min(refresh,cap));
      assert.equal(h.frames.size,1,'each RAF schedules only its single successor');
    } finally {h.scene.dispose();}
  });
}

test('an irregular display cadence retains the requested duel render rate',()=>{
  const h=harness(),state=snapshot();state.frame_limit=45;
  try {
    h.scene.update(state);renderTick(h,0);
    let elapsed=0,count=0;
    for(let frame=0;elapsed<2000;frame++) {
      const delta=[15,18,16,17][frame%4];elapsed+=delta;
      count+=Number(renderTick(h,delta));
    }
    const actual=count*1000/elapsed;
    assert.ok(actual>44&&actual<46,`actual visible rate was ${actual} FPS`);
  } finally {h.scene.dispose();}
});

test('live duel cap changes render immediately and unlimited or invalid limits keep rendering',()=>{
  const h=harness(),state=snapshot();state.frame_limit=30;
  try {
    h.scene.update(state);assert.equal(renderTick(h,0),true);assert.equal(renderTick(h,10),false);
    state.frame_limit=60;h.scene.update(state);assert.equal(renderTick(h,0),true);
    assert.equal(renderTick(h,5),false);assert.equal(renderTick(h,12),true);
    for(const cap of [0,-1,9,NaN,Infinity,'invalid']) {
      state.frame_limit=cap;h.scene.update(state);
      assert.equal(renderTick(h,0),true);assert.equal(renderTick(h,1),true);
    }
    state.frame_limit=45;h.scene.update(state);assert.equal(renderTick(h,0),true);
    assert.equal(renderTick(h,21),false);assert.equal(renderTick(h,1.3),true);
    assert.equal(renderTick(h,0),false,'a duplicate RAF timestamp cannot render twice at a capped rate');
  } finally {h.scene.dispose();}
});

test('late duel RAFs render once and resume their cap without replaying missed frames',()=>{
  const h=harness(),state=snapshot();state.frame_limit=45;
  try {
    h.scene.update(state);renderTick(h,0);
    assert.equal(renderTick(h,50),true);
    assert.equal(renderTick(h,1000),true);
    assert.equal(renderTick(h,0),false);
    assert.equal(renderedFrames(h,120,2),90);
    assert.equal(renderTick(h,-3000),true,'a restarted RAF timestamp starts a fresh render cadence');
    assert.equal(renderTick(h,0),false);
  } finally {h.scene.dispose();}
});

test('a frozen or resumed replay clock does not freeze wall-clock duel rendering',()=>{
  let presentationTime=0;
  const clock={paused:true,speed:4,now:()=>presentationTime},h=harness({presentationClock:clock}),state=snapshot();
  state.frame_limit=45;state.playback_speed=4;
  try {
    h.scene.update(state);renderTick(h,0);
    assert.equal(renderedFrames(h,120,1),45,'a paused replay still displays 45 wall-clock frames');
    clock.paused=false;presentationTime=20000;
    assert.equal(renderTick(h,1000),true);assert.equal(renderTick(h,0),false);
    assert.equal(renderedFrames(h,120,1),45,'resuming a distant replay time does not change the render cap');
  } finally {h.scene.dispose();}
});

test('GPU context restoration renders immediately before restarting the duel cap',()=>{
  const h=harness({onError(){}}),state=snapshot();state.frame_limit=30;
  try {
    h.scene.update(state);renderTick(h,0);assert.equal(renderTick(h,5),false);
    h.scene.canvas.dispatch('webglcontextlost');assert.equal(renderTick(h,5),false);
    h.scene.canvas.dispatch('webglcontextrestored');
    assert.equal(renderTick(h,0),true);assert.equal(h.scene.contextLost,false);
    assert.equal(renderTick(h,10),false);assert.equal(renderTick(h,24),true);
  } finally {h.scene.dispose();}
});

test('a failed duel render can retry at the same timestamp without consuming its cadence slot',()=>{
  const errors=[],h=harness({onError:(_error,details)=>errors.push(details)}),state=snapshot();state.frame_limit=30;
  try {
    h.scene.update(state);renderTick(h,0);
    const originalRender=h.renderer.render.bind(h.renderer);let fail=true,attempts=0;
    h.renderer.render=(...args)=>{attempts++;if(fail)throw new Error('Transient render failure');return originalRender(...args);};
    assert.equal(renderTick(h,34),false);assert.equal(attempts,1);
    fail=false;assert.equal(renderTick(h,0),true);const successfulAttempts=attempts;assert.ok(successfulAttempts>1);
    assert.equal(renderTick(h,0),false);assert.equal(attempts,successfulAttempts);
    assert.equal(errors.filter(details=>details.phase==='frame').length,1);
  } finally {h.scene.dispose();}
});

test('a completed movement waits for a visible capped frame before acknowledging its revision',()=>{
  let presentationTime=0;
  const h=harness({presentationClock:{paused:false,now:()=>presentationTime}}),base=snapshot({animations:true});
  base.revision=1;base.frame_limit=30;
  try {
    h.scene.update(base);renderTick(h,0);
    const next=snapshot({hand:0,monster:true,animations:true}),monster=next.players[0].zones.monster[0];
    next.revision=2;next.frame_limit=30;
    next.events=[{id:1,type:'move',from:{player:0,location:2,sequence:0},to:{player:0,location:4,sequence:0},from_position:1,to_position:1,card:monster}];
    h.scene.update(next);assert.equal(renderTick(h,1),false);
    const record=h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='monster')[0].userData.record;
    assert.ok(record.motion);presentationTime=record.motion.start+record.motion.duration+1;
    assert.equal(renderTick(h,5),false);assert.equal(record.motion,null);
    assert.ok(h.scene.pendingPresentationDuration>0,'a processed final pose still has not reached the canvas');
    assert.equal(renderTick(h,34),true);assert.equal(h.scene.pendingPresentationDuration,0);
    h.scene.update(next);assert.equal(h.scene.pendingPresentationDuration,0,'the rendered revision cannot re-arm itself');
  } finally {h.scene.dispose();}
});
