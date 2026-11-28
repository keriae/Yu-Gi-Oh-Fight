import test from 'node:test';
import assert from 'node:assert/strict';
import {harness, snapshot} from './helpers/duel-scene-harness.mjs';
import {cardPose} from '../../../clients/web/duel-scene.js';

test('lost GPU context suspends field input and presentation acknowledgement until the newest snapshot is rendered',()=>{
  const changes=[],errors=[],h=harness({onContextChange:state=>changes.push(state.lost),onError:(_error,details)=>errors.push(details)});
  const first={...snapshot({animations:true}),revision:1,prompt:{id:'first',kind:11,actions:[{id:'summon',card:{code:89631139,player:0,location:2,sequence:0}}]}};
  h.scene.update(first);h.tick(1000);
  assert.equal(h.scene.pendingPresentationDuration,0);
  const rendered=h.renderer.scenes.length,canvas=h.scene.canvas;
  assert.equal(canvas.dispatch('webglcontextlost'),true,'preventDefault permits native context restoration');
  canvas.dispatch('webglcontextlost');
  assert.equal(h.scene.contextLost,true);assert.ok(h.scene.pendingPresentationDuration>0);
  canvas.dispatch('click',h.point(cardPose(0,'hand',0,1).position));
  canvas.dispatch('keydown',{key:'ArrowRight'});canvas.dispatch('keydown',{key:'Enter'});
  assert.equal(h.callbacks.card.length,0);
  const next={...snapshot({hand:2,animations:true}),revision:2,events:[{id:1,type:'draw',player:0,count:1}],prompt:{id:'second',kind:11,actions:[]}};
  next.players[0].lp=6500;h.scene.update(next);h.tick(5000);
  assert.equal(h.renderer.scenes.length,rendered,'a failed GPU cannot count as a completed canvas frame');
  assert.ok(h.scene.pendingPresentationDuration>0);
  canvas.dispatch('webglcontextrestored');
  assert.equal(h.scene.contextLost,true,'input remains blocked until the rebuilt context displays a frame');
  assert.deepEqual(changes,[true]);
  assert.ok(h.scene.pendingPresentationDuration>0,'restoring targets alone is not a displayed frame');
  h.tick(0);
  assert.equal(h.scene.contextLost,false);
  assert.equal(h.scene.pendingPresentationDuration,0);
  assert.equal(h.objects(object=>object.userData.kind==='card'&&object.userData.record.zone==='hand').length,2);
  assert.equal(h.scene.presentedLifePoints[0],6500);
  assert.equal(h.callbacks.sound.filter(([name])=>name==='draw').length,0,'hidden old effects are not replayed after restoration');
  assert.deepEqual(changes,[true,false]);assert.equal(errors.filter(details=>details.phase==='context-lost').length,1);
  h.scene.dispose();assert.equal(canvas.listeners.size,0);assert.equal(h.frames.size,0);
  canvas.dispatch('webglcontextlost');canvas.dispatch('webglcontextrestored');assert.deepEqual(changes,[true,false]);
});

test('a failed GPU restoration keeps the scene blocked and exposes a recovery error for remounting',()=>{
  const errors=[],h=harness({onError:(_error,details)=>errors.push(details)});
  h.scene.update(snapshot());h.tick();h.scene.canvas.dispatch('webglcontextlost');
  h.renderer.setSize=()=>{throw new Error('GPU target allocation failed');};
  assert.doesNotThrow(()=>h.scene.canvas.dispatch('webglcontextrestored'));
  assert.equal(h.scene.contextLost,true);assert.ok(h.scene.pendingPresentationDuration>0);
  assert.ok(errors.some(details=>details.phase==='context-restore'&&details.recoverable===false));
  assert.doesNotThrow(()=>h.scene.dispose());assert.equal(h.scene.pendingPresentationDuration,0);assert.equal(h.host.children.length,0);
});

test('native GPU loss before its DOM event never counts a silent renderer return as recovery',()=>{
  const changes=[],h=harness({onError(){},onContextChange:state=>changes.push(state.lost)});
  let lost=true;h.renderer.getContext=()=>({isContextLost:()=>lost});
  h.scene.update(snapshot());h.tick();
  assert.equal(h.scene.contextLost,true);assert.ok(h.scene.pendingPresentationDuration>0);assert.deepEqual(changes,[true]);
  h.scene.canvas.dispatch('webglcontextlost');assert.deepEqual(changes,[true]);
  lost=false;h.scene.canvas.dispatch('webglcontextrestored');assert.equal(h.scene.contextLost,true);
  h.tick(0);assert.equal(h.scene.contextLost,false);assert.deepEqual(changes,[true,false]);h.scene.dispose();
});

test('scene disposal reclaims every independent resource and listener after one resource and renderer disposal fail',()=>{
  const errors=[],h=harness({onError:(_error,details)=>errors.push(details)});
  h.scene.update(snapshot({hand:2}));h.tick();
  let first=0,last=0;
  h.requests[0].texture.addEventListener('dispose',()=>{first++;throw new Error('Resource disposal failed');});
  h.requests.at(-1).texture.addEventListener('dispose',()=>last++);
  h.renderer.dispose=()=>{throw new Error('Renderer disposal failed');};
  assert.doesNotThrow(()=>h.scene.dispose());
  assert.equal(first,1);assert.equal(last,1);
  assert.equal(h.renderer.lost,1);assert.equal(h.frames.size,0);assert.equal(h.scene.canvas.listeners.size,0);
  assert.equal(h.windowListeners.size,0);assert.equal(h.viewportListeners.size,0);assert.equal(h.host.children.length,0);
  assert.ok(errors.some(details=>details.phase==='dispose'&&details.count===2));
  assert.doesNotThrow(()=>h.scene.dispose());assert.equal(first,1);assert.equal(last,1);
});

test('failed initial scene sizing rolls back its context, DOM, observers and late texture completions',()=>{
  let host,renderer,observer;const requests=[],errors=[];
  assert.throws(()=>harness({
    onHost:value=>{host=value;},onResizeObserver:value=>{observer=value;},onTextureRequest:value=>requests.push(value),
    onRenderer:value=>{renderer=value;renderer.setSize=()=>{throw new Error('Initial framebuffer allocation failed');};},
    onError:error=>errors.push(error),
  }),/Initial framebuffer allocation failed/);
  assert.equal(host.children.length,0);assert.equal(renderer.disposed,true);assert.equal(renderer.lost,1);assert.equal(observer.disconnected,true);
  let disposed=0;requests[0].texture.addEventListener('dispose',()=>disposed++);
  assert.doesNotThrow(()=>requests[0].finish());assert.equal(disposed,1);assert.equal(errors.length,0);
});

test('a font request failing after scene disposal never notifies a replacement page',async()=>{
  let reject;const font=new Promise((_resolve,rejectFont)=>{reject=rejectFont;}),errors=[];
  const h=harness({FontFace:class {load(){return font;}},onError:error=>errors.push(error)});
  h.scene.dispose();reject(new Error('Late font request failed'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(errors.length,0);assert.equal(h.host.children.length,0);
});
