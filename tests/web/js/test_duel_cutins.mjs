import test from 'node:test';
import assert from 'node:assert/strict';
import {mountDuelCutins} from '../../../clients/web/duel-cutins.js';
import {createDuelPresentationClock} from '../../../clients/web/duel-presentation-sync.js';
const state={id:'room',status:'playing',events:[],players:[{zones:{monster:[]}},{zones:{monster:[]}}]};
const settle=async()=>{for(let i=0;i<16;i++)await Promise.resolve();};
function timing() {
  let now=0,id=0;const timers=new Map();
  const clock=createDuelPresentationClock({now:()=>now,setTimeout(callback,delay){timers.set(++id,{callback,at:now+delay});return id;},clearTimeout:id=>timers.delete(id)});
  return {clock,timers,async advance(ms){const target=now+ms;for(;;){const entry=[...timers].filter(([,timer])=>timer.at<=target).sort((a,b)=>a[1].at-b[1].at)[0];if(!entry)break;now=entry[1].at;timers.delete(entry[0]);entry[1].callback();await settle();}now=target;await settle();}};
}
test('cutins retain the public summoned card after it leaves and release busy when a seek interrupts loading',async()=>{
  let resolve;const changes=[],lookups=[],pending=new Promise(done=>{resolve=done;});
  const cutins=mountDuelCutins({isConnected:true},{onBusyChange:value=>changes.push(value),loadItems:()=>{lookups.push('loaded');return pending;}});
  cutins.update(state);
  cutins.update({...state,events:[{id:1,type:'summon',position:1,at:{player:0,location:4,sequence:0},card:{code:89631139,position:1}}]});
  assert.equal(cutins.busy,true);assert.equal(lookups.length,1);
  cutins.update(state,{seek:true});assert.equal(cutins.busy,false);assert.deepEqual(changes,[true,false]);
  resolve([]);await Promise.resolve();await Promise.resolve();assert.equal(cutins.busy,false);cutins.dispose();
});
test('a hidden summon does not use a later face-up replacement at the same sequence',()=>{
  let lookups=0;const cutins=mountDuelCutins({isConnected:true},{loadItems:async()=>{lookups++;return [];}});
  cutins.update(state);
  cutins.update({...state,players:[{zones:{monster:[{code:89631139,position:1,sequence:0}]}}],events:[{id:1,type:'summon',position:8,at:{player:0,location:4,sequence:0}}]});
  assert.equal(lookups,0);assert.equal(cutins.busy,false);cutins.dispose();
});

test('native summon cutins retain the live duel frame cap including unlimited zero',async()=>{
  const time=timing(),host={isConnected:true,appendChild(){},ownerDocument:{createElement(){return {dataset:{},remove(){}};}}};
  let fps=120,previewOptions;
  const cutins=mountDuelCutins(host,{presentationClock:time.clock,frameLimit:()=>fps,
    loadItems:async()=>[{code:89631139,duration:1}],loadPreview:async()=>({mountSummonPreview(_host,_item,options){previewOptions=options;return {ready:Promise.resolve({setAnimation(){},play(){}}),dispose(){}};}})});
  cutins.update(state);cutins.update({...state,events:[{id:1,type:'summon',position:1,at:{player:0,location:4,sequence:0},card:{code:89631139,position:1}}]});await settle();
  assert.equal(previewOptions.frameLimit(),120);fps=0;assert.equal(previewOptions.frameLimit(),0);
  cutins.dispose();time.clock.dispose();
});
test('a winning snapshot still plays the original public summon after its slot is replaced',async()=>{
  let started;const start=new Promise(resolve=>{started=resolve;}),host={isConnected:true,appendChild(){},ownerDocument:{createElement(){return {dataset:{},remove(){}};}}};
  const cutins=mountDuelCutins(host,{
    loadItems:async()=>[{code:89631139,duration:1,animation:'native-animation'}],
    loadPreview:async()=>({mountSummonPreview(){return {ready:Promise.resolve({setAnimation(){},play(){}}),dispose(){}};}}),
    onStart:(event,item)=>started({event,item})
  });
  cutins.update(state);
  cutins.update({...state,status:'finished',players:[{zones:{monster:[{code:12345,position:1,sequence:0}]}}],events:[{id:1,type:'summon',position:1,at:{player:0,location:4,sequence:0},card:{code:89631139,position:1}}]});
  const result=await start;assert.equal(result.event.card.code,89631139);assert.equal(result.item.code,89631139);assert.equal(cutins.busy,true);cutins.dispose();assert.equal(cutins.busy,false);
});

test('over 64 public summon cutins play once in FIFO order with only one preview alive and seek clears the remaining batch',async()=>{
  const time=timing(),timers=time.timers,started=[],host={isConnected:true,appendChild(){},ownerDocument:{createElement(){return {dataset:{},remove(){}};}}};
  let alive=0,maxAlive=0,cutins;
  try {
    cutins=mountDuelCutins(host,{presentationClock:time.clock,loadItems:async()=>[{code:89631139,duration:1}],loadPreview:async()=>({mountSummonPreview(){let disposed=false;alive++;maxAlive=Math.max(maxAlive,alive);return {ready:Promise.resolve({setAnimation(){},play(){}}),dispose(){if(!disposed){disposed=true;alive--;}}};}}),onStart:event=>started.push(event.id)});
    const events=Array.from({length:100},(_,index)=>({id:index+1,type:'summon',position:1,at:{player:0,location:4,sequence:0},card:{code:89631139,position:1}})),next={...state,revision:1,events};
    cutins.update(state);cutins.update(next);
    for(let index=0;index<100;index++) {
      await settle();assert.equal(started[index],index+1);assert.equal(alive,1);
      if(index===40)cutins.update({...next,revision:2});
      await time.advance(1600);
    }
    await settle();assert.equal(started.length,100);assert.equal(maxAlive,1);assert.equal(alive,0);assert.equal(cutins.busy,false);
    const later={...next,events:[...events,...Array.from({length:70},(_,index)=>({...events[0],id:index+101}))]};cutins.update(later);await settle();assert.equal(cutins.busy,true);
    cutins.update(later,{seek:true});await settle();assert.equal(cutins.busy,false);assert.equal(timers.size,0);assert.equal(alive,0);
  } finally {cutins?.dispose();time.clock.dispose();}
});

test('Stop keeps queued summons waiting while the active Spine animation finishes at its current speed',async()=>{
  const time=timing(),started=[],finished=[],players=[],host={isConnected:true,appendChild(){},ownerDocument:{createElement(){return {dataset:{},remove(){}};}}};
  let lookups=0;
  const cutins=mountDuelCutins(host,{presentationClock:time.clock,
    loadItems:async()=>{lookups++;return [{code:89631139,duration:1}];},
    loadPreview:async()=>({mountSummonPreview(){const player={speed:1,setAnimation(){},play(){}};players.push(player);return {ready:Promise.resolve(player),dispose(){}};}}),
    onStart:event=>started.push(event.id),onFinish:event=>finished.push(event.id)});
  const events=[1,2].map(id=>({id,type:'summon',position:1,at:{player:0,location:4,sequence:0},card:{code:89631139,position:1}}));
  cutins.update(state);time.clock.setPaused(true);cutins.update({...state,events});await settle();
  assert.equal(cutins.busy,true);assert.equal(lookups,0);assert.deepEqual(started,[]);
  time.clock.setPaused(false);await settle();assert.deepEqual(started,[1]);
  await time.advance(400);time.clock.setPaused(true);time.clock.setSpeed(2.5);
  assert.equal(players[0].speed,2.5);await time.advance(479);assert.deepEqual(finished,[]);
  await time.advance(1);assert.deepEqual(finished,[1]);assert.deepEqual(started,[1]);
  assert.equal(cutins.busy,true,'the remaining public summon still holds ACK');
  await time.advance(10000);assert.deepEqual(started,[1]);
  time.clock.setPaused(false);await settle();assert.deepEqual(started,[1,2]);assert.equal(players[1].speed,2.5);
  await time.advance(640);assert.deepEqual(finished,[1,2]);assert.equal(cutins.busy,false);
  cutins.dispose();time.clock.dispose();assert.equal(time.timers.size,0);
});

test('disposing a paused cutin queue removes its resume listener and never creates a later preview',async()=>{
  const time=timing();let lookups=0;
  const cutins=mountDuelCutins({isConnected:true},{presentationClock:time.clock,loadItems:async()=>{lookups++;return [];}});
  cutins.update(state);time.clock.setPaused(true);
  cutins.update({...state,events:[{id:1,type:'summon',position:1,at:{player:0,location:4,sequence:0},card:{code:89631139,position:1}}]});
  assert.equal(cutins.busy,true);cutins.dispose();time.clock.setPaused(false);await settle();
  assert.equal(lookups,0);assert.equal(cutins.busy,false);assert.equal(time.timers.size,0);time.clock.dispose();
});

function previewHost(){return {isConnected:true,appendChild(){},ownerDocument:{createElement(){return {dataset:{},remove(){this.removed=true;}};}}};}
const summonCard={code:89631139,position:1,player:0};
test('scheduled cutins preload resources but only scene requests play them, respecting disabled settings',async()=>{
  const time=timing(),started=[],options=[];
  const cutins=mountDuelCutins(previewHost(),{scheduled:true,presentationClock:time.clock,loadItems:async()=>[{code:89631139}],
    loadPreview:async()=>({mountSummonPreview(_host,_item,value){options.push(value);return {ready:Promise.resolve({play(){}}),play(){},dispose(){}};}}),onStart:event=>started.push(event.id)});
  cutins.update(state);cutins.update({...state,events:[{id:1,type:'summon',position:1,card:summonCard}]});await settle();
  assert.deepEqual(started,[]);assert.equal(cutins.busy,false);
  const played=cutins.play(summonCard,2,{player:1,viewerSide:1});await settle();
  assert.equal(options[0].autoplay,false);assert.equal(options[0].loop,false);assert.equal(options[0].player,1);assert.equal(options[0].viewerSide,1);
  assert.deepEqual(started,[2]);await time.advance(1599);assert.equal(cutins.busy,true);await time.advance(1);assert.equal(await played,true);
  for(const disabled of [{animations_enabled:false},{presentation:{cutin:false}},{presentation:{summon:false}},{status:'waiting'}]){
    cutins.update({...state,...disabled});assert.equal(await cutins.play(summonCard,3),false);
  }
  cutins.dispose();time.clock.dispose();
});

test('seek cancels a permanent resource load and a new room immediately uses fresh resources',async()=>{
  const time=timing(),started=[];let lookups=0;
  const cutins=mountDuelCutins(previewHost(),{scheduled:true,presentationClock:time.clock,loadItems:()=>++lookups===1?new Promise(()=>{}):Promise.resolve([{code:89631139}]),
    loadPreview:async()=>({mountSummonPreview(){return {ready:Promise.resolve({play(){}}),play(){},dispose(){}};}}),onStart:event=>started.push(event.id)});
  cutins.update(state);const old=cutins.play(summonCard,1);await settle();
  cutins.update({...state,id:'new-room'},{seek:true});const next=cutins.play(summonCard,2);await settle();
  assert.equal(await old,false);assert.deepEqual(started,[2]);assert.equal(lookups,2);
  await time.advance(1600);assert.equal(await next,true);assert.equal(cutins.busy,false);cutins.dispose();time.clock.dispose();
});

test('missing and timed-out resources release the request, and faulty disposal/reporting never leave a busy queue',async()=>{
  const time=timing();let lookups=0,disposed=0;const errors=[];
  const cutins=mountDuelCutins(previewHost(),{scheduled:true,loadTimeoutMs:5,presentationClock:time.clock,
    loadItems:()=>++lookups===1?new Promise(()=>{}):Promise.resolve([{code:89631139}]),
    loadPreview:async()=>({mountSummonPreview(){return {ready:Promise.resolve({play(){}}),play(){},dispose(){disposed++;throw new Error('mock disposal failure');}};}}),
    onError:error=>{errors.push(error.message);throw new Error('mock reporting failure');}});
  cutins.update(state);assert.equal(await cutins.play(summonCard,1),false);await settle();assert.equal(cutins.busy,false);
  assert.equal(await cutins.play({...summonCard,code:12345},2),false);
  const next=cutins.play(summonCard,3);await settle();await time.advance(1600);assert.equal(await next,true);
  assert.equal(disposed,1);assert.equal(cutins.busy,false);assert.equal(errors.length,2);
  cutins.dispose();time.clock.dispose();
});

test('a late old preview result cannot clear the next room or leave its layer alive',async()=>{
  const time=timing(),started=[];let resolveOld,previews=0,removed=0;
  const cutins=mountDuelCutins(previewHost(),{scheduled:true,presentationClock:time.clock,loadItems:async()=>[{code:89631139}],
    loadPreview:async()=>({mountSummonPreview(){const old=++previews===1;return {ready:old?new Promise(resolve=>{resolveOld=resolve;}):Promise.resolve({play(){}}),play(){},dispose(){removed++;}};}}),onStart:event=>started.push(event.id)});
  cutins.update(state);const old=cutins.play(summonCard,1);await settle();
  cutins.update({...state,id:'new-room'});const next=cutins.play(summonCard,2);await settle();assert.equal(await old,false);assert.deepEqual(started,[2]);
  resolveOld({play(){}});await settle();assert.equal(cutins.busy,true);assert.equal(removed,1);
  await time.advance(1600);assert.equal(await next,true);assert.equal(removed,2);assert.equal(cutins.busy,false);cutins.dispose();time.clock.dispose();
});
