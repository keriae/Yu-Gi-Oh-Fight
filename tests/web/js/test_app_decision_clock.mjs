/** Decision time follows the current prompt's completed local presentation. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,humanDuel,copy,settleDuelUI} from './helpers/client-harness.mjs';
import {mountDuelClock} from '../../../clients/web/duel-clock.js';
import {mountDuelPresentationSync} from '../../../clients/web/duel-presentation-sync.js';

function fixture() {
  const h=harness();humanDuel(h,{kind:13,actions:[{id:'yes',kind:'yes',label:'是'},{id:'no',kind:'no',label:'否'}]});
  Object.assign(h.S,{duelConnection:'connected',duelSceneLoading:false,duelResourcesPreparing:false,duelResourceError:'',duelActionUncertain:false});
  h.S.duel.players=[{id:'A',name:'我方',ai:false},{id:'B',name:'对方',ai:false}];
  h.S.duel.presentation_sync=true;h.S.duel.revision=4;
  h.S.duel.clock={enabled:true,enforced:true,limit_seconds:300,remaining_ms:{A:300000,B:300000},active_player:'A',pause_reason:null,
    version:1,sampled_at:1000,prompt_id:h.S.duel.prompt.id,prompt_revision:4};
  const scene={pendingPresentationDuration:0},cutins={busy:false},sync={acknowledgedRevision:4,pending:false,paused:false,update(){},dispose:async()=>{}};
  h.setScene(scene);h.override('duelCutins',cutins);h.override('duelPresentationSync',sync);h.override('duelPresentationSyncRoomId',h.S.duel.id);
  let clockOptions;
  h.override('mountDuelClock',(_host,options)=>{clockOptions=options;return {update(){},dispose(){}};});
  h.context.updateDuelClock();
  return {h,scene,cutins,sync,options:clockOptions,ready:()=>clockOptions.isDecisionReady()};
}

test('the mounted decision clock stays paused through long scenes, cutins, loading and submission',()=>{
  const f=fixture(),{h,scene,cutins,ready}=f;
  assert.equal(ready(),true);
  for(const [set,clear] of [
    [()=>scene.pendingPresentationDuration=60000,()=>scene.pendingPresentationDuration=0],
    [()=>cutins.busy=true,()=>cutins.busy=false],
    [()=>h.S.duelSceneLoading=true,()=>h.S.duelSceneLoading=false],
    [()=>h.S.duelResourcesPreparing=true,()=>h.S.duelResourcesPreparing=false],
    [()=>h.S.duel.resource_loading={pending:true},()=>delete h.S.duel.resource_loading],
    [()=>h.S.actionSubmitting=true,()=>h.S.actionSubmitting=false],
  ]) {
    set();assert.equal(ready(),false);clear();assert.equal(ready(),true);
  }
});

test('only the current prompt ACK resumes decision time; stable metadata and heartbeats keep it running',()=>{
  const {h,sync,ready}=fixture();
  h.S.duel.revision=6;h.S.duel.prompt={...h.S.duel.prompt,id:'next-prompt'};
  h.S.duel.clock={...h.S.duel.clock,prompt_id:'next-prompt',prompt_revision:6};
  assert.equal(ready(),false,'an old prompt ACK cannot enable the next response');
  sync.acknowledgedRevision=6;assert.equal(ready(),true);
  h.S.duel.revision=9;h.S.duel.ai_status={running:false};sync.pending=true;
  assert.equal(ready(),true,'a normal heartbeat and public metadata do not invalidate the stable prompt ACK');
  h.S.duel.clock={...h.S.duel.clock,prompt_id:'older-prompt'};
  assert.equal(ready(),false,'a mismatched clock prompt cannot lend its older revision to this prompt');
  h.S.duel.clock={...h.S.duel.clock,prompt_id:'next-prompt'};sync.paused=true;
  assert.equal(ready(),false);
});

test('an initial or reopened synchronized room waits for its first ACK',()=>{
  const {h,sync,ready}=fixture();
  sync.acknowledgedRevision=-1;assert.equal(ready(),false);
  h.override('duelPresentationSync',null);assert.equal(ready(),false);
  h.override('duelPresentationSync',sync);h.override('duelPresentationSyncRoomId','departed-room');
  assert.equal(ready(),false);
  h.override('duelPresentationSyncRoomId',h.S.duel.id);sync.acknowledgedRevision=4;
  assert.equal(ready(),true);
  h.S.duel.presentation_sync=false;h.override('duelPresentationSync',null);
  assert.equal(ready(),true,'a room without presentation synchronization starts when local input is ready');
});

test('the actual counter preserves its full budget during animation and starts only after the current ACK',()=>{
  const {h,scene,sync}=fixture(),host=h.node('#native-duel-clock');
  let time=0,sequence=0,nodes=[];const frames=new Map();
  Object.defineProperty(host,'innerHTML',{configurable:true,set(value){
    nodes=[...value.matchAll(/data-duel-clock-player="([^"]+)"/g)].map(([,id])=>{
      const number={textContent:''},progress={setAttribute(){}};
      return {dataset:{duelClockPlayer:id},title:'',number,setAttribute(){},
        querySelector:selector=>selector==='[data-duel-clock-seconds]'?number:progress};
    });
  }});
  host.querySelectorAll=()=>nodes;host.replaceChildren=()=>{nodes=[];};
  h.context.disposeDuelClock();
  scene.pendingPresentationDuration=60000;sync.acknowledgedRevision=-1;
  let control;
  h.override('mountDuelClock',(element,options)=>control=mountDuelClock(element,{...options,now:()=>time,
    requestAnimationFrame:callback=>{frames.set(++sequence,callback);return sequence;},cancelAnimationFrame:id=>frames.delete(id)}));
  h.context.updateDuelClock();
  const tick=value=>{time=value;const current=[...frames.values()];frames.clear();for(const callback of current)callback(value);};
  const seconds=()=>nodes.find(node=>node.dataset.duelClockPlayer==='A').number.textContent;
  try {
    tick(20000);assert.equal(seconds(),'300','long animation never spends the response budget');
    scene.pendingPresentationDuration=0;tick(25000);assert.equal(seconds(),'300','finished animation still waits for ACK');
    sync.acknowledgedRevision=4;tick(25050);assert.equal(seconds(),'300');
    tick(27050);assert.equal(seconds(),'298','only the ready decision interval is charged');
  } finally {control.dispose();}
});

test('presentation synchronization withholds the current revision during dynamic resource waits',async()=>{
  for(const serverWait of [false,true]) {
    const {h}=fixture(),calls=[];let now=0,sync;
    h.override('duelPresentationSync',null);h.override('duelPresentationSyncRoomId',null);
    h.override('driveAI',async()=>{});
    h.override('mountDuelPresentationSync',options=>sync=mountDuelPresentationSync({...options,clientId:'decision-test',now:()=>now}));
    h.override('api',async(path,method,body)=>{calls.push({path,method,body:copy(body)});return {completed_revision:body?.completed_revision??-1};});
    if(serverWait)h.S.duel.resource_loading={pending:true};else h.S.duelResourcesPreparing=true;
    try {
      h.context.ensureDuelPresentationSync();await sync.ready;await settleDuelUI();
      assert.equal(sync.completedRevision,-1);assert.equal(sync.acknowledgedRevision,-1);
      now=20000;sync.check();await settleDuelUI();
      assert.equal(calls.filter(call=>call.method==='POST').at(-1).body.completed_revision,-1);
      assert.equal(h.context.duelDecisionReady(),false);
      if(serverWait)delete h.S.duel.resource_loading;else h.S.duelResourcesPreparing=false;
      sync.check();await settleDuelUI();
      assert.equal(sync.acknowledgedRevision,4);assert.equal(h.context.duelDecisionReady(),true);
      assert.equal(calls.filter(call=>call.method==='POST').at(-1).body.completed_revision,4);
    } finally {await sync.dispose();}
  }
});

test('scene and cutin queues are updated before the first decision-clock readiness read',()=>{
  const {h,scene,cutins}=fixture(),events=[];
  scene.update=state=>{events.push('scene');assert.equal(state.id,h.S.duel.id);scene.pendingPresentationDuration=12000;};
  cutins.update=state=>{events.push('cutin');assert.equal(state.id,h.S.duel.id);cutins.busy=true;};
  for(const name of ['refreshDuelInspector','updateDuelPlaybackControls','updateDuelLog','updateFieldMusic','maybeAutoChain','updateDuelResult'])h.override(name,()=>{});
  h.override('duelPlayerHud',()=> '');h.override('renderDuelTurn',()=> '');
  h.override('ensureDuelPresentationSync',()=>events.push('sync'));
  h.override('updateDuelClock',()=>{events.push('clock');assert.equal(h.context.duelDecisionReady(),false);});
  assert.equal(h.context.duelDecisionReady(),true);
  h.context.updateDuelDOM();
  assert.deepEqual(events,['scene','cutin','clock','sync']);
});

test('a late clock ACK from another room cannot repaint the current decision clock',async()=>{
  const {h}=fixture();let sync,resolve,options;
  const gate=new Promise(done=>resolve=done);
  h.override('duelPresentationSync',null);h.override('duelPresentationSyncRoomId',null);
  h.override('driveAI',async()=>{});
  h.override('mountDuelPresentationSync',value=>{options=value;sync=mountDuelPresentationSync({...value,clientId:'late-clock'});return sync;});
  h.override('api',async(_path,method)=>method==='POST'?gate:{released:true});
  h.context.ensureDuelPresentationSync();await settleDuelUI();
  const next={...copy(h.S.duel),id:'other-room',clock:{...copy(h.S.duel.clock),version:2}};
  h.S.duel=next;
  try {
    resolve({completed_revision:4,clock:{...next.clock,version:99}});await sync.ready;await settleDuelUI();
    assert.equal(h.S.duel,next);assert.equal(h.S.duel.clock.version,2);
    options.onClock({...next.clock,version:100});
    assert.equal(h.S.duel,next,'the app guard also rejects a late callback directly');
  } finally {await sync.dispose();}
});
