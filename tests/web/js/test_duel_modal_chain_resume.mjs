/** Dismissing a reader must not wait for a 25-second unchanged match poll. */
import test from 'node:test';
import {assert,copy,deferred,harness,humanDuel,duelOverlayDOM,settleDuelUI} from './helpers/client-harness.mjs';

function fixture(){
  const h=harness(),ui=duelOverlayDOM(h),calls=[];
  humanDuel(h,{kind:16,special_count:0,actions:[{id:'0',kind:'pass',label:'不发动'}]});
  h.S.duel.mode='match';h.S.chainTiming='smart';
  h.override('api',async(path,_method,body)=>{
    calls.push({path,body:body&&copy(body)});
    return {...copy(h.S.duel),revision:h.S.duel.revision+1,prompt:null};
  });
  h.modal('查看卡组','<p>当前卡组</p>');
  return {h,ui,calls};
}

test('closing the current reader resumes its empty native chain before an unchanged match long poll returns',async()=>{
  const {h,calls}=fixture(),poll=deferred();
  // A long poll follows a complete snapshot that establishes its state token.
  h.applyState({...copy(h.S.duel),transport:{version:1,kind:'full',state_token:'a'.repeat(64)}});
  h.override('api',async(path,method,body)=>{
    calls.push({path,method,body:body&&copy(body)});
    if(method==='GET')return poll.promise;
    return {...copy(h.S.duel),revision:2,prompt:null};
  });
  h.startDuelPoll();const first=[...h.timers.entries()].find(([,timer])=>timer.delay===0);
  h.timers.delete(first[0]);const waiting=first[1].fn();await settleDuelUI();
  assert.match(calls[0].path,/since=1&wait=25/);assert.equal(calls.length,1);
  h.context.requestModalClose();await settleDuelUI();
  assert.equal(calls.length,2);assert.equal(calls[1].path,'/api/duels/room-A/respond');
  assert.deepEqual(calls[1].body,{prompt_id:'human-p1',action_ids:['0']});
  h.S.route='home';h.stopDuelPoll();poll.resolve(copy(h.S.duel));await waiting;
});

test('reader dismissal keeps native response and presentation locks',async()=>{
  for(const locked of ['response','ai','connection','uncertain','presentation','forced','manual-chain']){
    const {h,calls}=fixture();
    if(locked==='response')h.S.actionSubmitting=true;
    if(locked==='ai')h.S.aiBusy=true;
    if(locked==='connection')h.S.duelConnection='reconnecting';
    if(locked==='uncertain')h.S.duelActionUncertain=true;
    if(locked==='presentation')h.setScene({pendingPresentationDuration:500});
    if(locked==='forced')h.S.duel.prompt.forced=true;
    if(locked==='manual-chain'){
      h.S.chainTiming='all';h.S.duel.prompt.actions.push({id:'1',kind:'activate',card:{code:89631139}});
    }
    h.context.requestModalClose();await settleDuelUI();assert.deepEqual(calls,[],locked);
  }
});

test('replacing a reader with another popup does not answer a blocked chain',async()=>{
  const {h,ui,calls}=fixture();h.modal('新的卡片详情','<p>还在阅读</p>');await settleDuelUI();
  assert.match(ui.root.innerHTML,/新的卡片详情/);assert.deepEqual(calls,[]);
});

test('an old dismissal cannot answer a new prompt or a replacement room from its close callback',async()=>{
  for(const changed of ['prompt','room','epoch','account']){
    const {h,ui,calls}=fixture();
    ui.root.onClose=()=>{
      if(changed==='prompt')h.S.duel.prompt.id='next-prompt';
      if(changed==='room')h.S.duel.id='new-room';
      if(changed==='epoch')h.S.duelEpoch++;
      if(changed==='account')h.S.accountEpoch++;
    };
    h.context.requestModalClose();await settleDuelUI();assert.deepEqual(calls,[],changed);
  }
});

test('a custom dismissal that keeps another popup open cannot unblock a native chain',async()=>{
  const {h,ui,calls}=fixture();ui.root.onRequestClose=()=>h.modal('需要先确认','<p>仍然阻塞输入</p>');
  h.context.requestModalClose();await settleDuelUI();assert.deepEqual(calls,[]);
  assert.match(ui.root.innerHTML,/需要先确认/);
});
