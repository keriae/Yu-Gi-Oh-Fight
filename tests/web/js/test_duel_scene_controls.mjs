/** Phase fixtures remain hit targets while the engine is asking for materials. */
import test from 'node:test';
import {assert,copy,harness,humanDuel} from './helpers/client-harness.mjs';

async function mounted(prompt={}){
  const h=harness();humanDuel(h,prompt);let callbacks,remaining=0;
  h.override('updateDuelDOM',()=>{});
  h.context.__loadScene=async()=>({mountDuelScene(_host,options){
    callbacks=options;
    return {update(){},setSelection(){},get pendingPresentationDuration(){return remaining;}};
  }});
  await h.mountScene();
  return {h,callbacks,present(value){remaining=value;}};
}

test('the phase fixture cannot reset card, tribute, sum or iterative materials outside command prompts',async()=>{
  for(const kind of [13,15,16,18,20,22,23,24,26]){
    const {h,callbacks}=await mounted({kind,min:1,max:3,actions:[{id:'0',kind:'select',card:{code:89631139,player:0,location:4,sequence:0}}]});
    h.S.choices=['0'];h.S.contextActions=['0'];h.S.actionOpen=false;
    callbacks.onPhase({source:'keyboard',anchorX:900,anchorY:200});
    assert.deepEqual(copy(h.S.choices),['0'],`prompt ${kind}`);
    assert.deepEqual(copy(h.S.contextActions),['0'],`prompt ${kind}`);
    assert.equal(h.S.actionOpen,false,`prompt ${kind}`);
  }
});

test('the phase fixture retains the current command while responses, AI or reconnection are pending',async()=>{
  for(const locked of ['ai','response','connection','uncertain','presentation']){
    const {h,callbacks,present}=await mounted({actions:[{id:'0',kind:'summon',card:{code:89631139}},{id:'1',kind:'end'}]});
    h.S.choices=['0'];h.S.contextActions=['0'];
    if(locked==='ai')h.S.aiBusy=true;
    if(locked==='response')h.S.actionSubmitting=true;
    if(locked==='connection')h.S.duelConnection='reconnecting';
    if(locked==='uncertain')h.S.duelActionUncertain=true;
    if(locked==='presentation')present(500);
    callbacks.onPhase({source:'pointer'});
    assert.deepEqual(copy(h.S.choices),['0'],locked);
    assert.deepEqual(copy(h.S.contextActions),['0'],locked);
    assert.equal(h.S.actionOpen,false,locked);
  }
});

test('a phase fixture requires an available native phase transition and opens the current command phases',async()=>{
  for(const available of [false,true]){
    const actions=[{id:'0',kind:'summon',card:{code:89631139}},{id:'shuffle',kind:'shuffle'}];
    if(available)actions.push({id:'end',kind:'end'});
    const {h,callbacks}=await mounted({actions});h.S.choices=['0'];h.S.contextActions=['0'];
    callbacks.onPhase({anchorX:900,anchorY:200});
    assert.equal(h.S.actionOpen,available);
    assert.deepEqual(copy(h.S.choices),available?[]:['0']);
    assert.deepEqual(copy(h.S.contextActions),available?['shuffle','end']:['0']);
  }
});

test('a phase callback from a departed scene cannot open the new room command prompt',async()=>{
  const {h,callbacks}=await mounted({actions:[{id:'end',kind:'end'}]});
  h.S.duel={...copy(h.S.duel),id:'another-room'};h.S.choices=['end'];
  callbacks.onPhase({anchorX:900,anchorY:200});
  assert.deepEqual(copy(h.S.choices),['end']);assert.equal(h.S.actionOpen,false);
});
