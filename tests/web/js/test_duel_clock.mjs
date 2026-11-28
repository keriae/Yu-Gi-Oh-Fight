import test from 'node:test';
import assert from 'node:assert/strict';
import {duelClockSeconds,duelClockTime,duelClockView,duelOperationStatus,mountDuelClock} from '../../../clients/web/duel-clock.js';

const snapshot = (overrides={}) => ({id:'match-A',status:'playing',mode:'match',players:[{id:'alice'},{id:'bob'}],
  clock:{enabled:true,limit_seconds:240,remaining_ms:{alice:240000,bob:120000},active_player:'alice',
    version:1,sampled_at:1700000000000,pause_reason:null,...overrides}});

function harness(state=snapshot(),options={}) {
  let time=0,sequence=0,nodes=[];
  const pending=new Map(),listeners=new Map();
  const document={hidden:false,addEventListener:(name,listener)=>listeners.set(name,listener),removeEventListener:name=>listeners.delete(name)};
  const layoutHost={style:{values:{},setProperty(name,value){this.values[name]=value;},removeProperty(name){delete this.values[name];}}};
  const host={ownerDocument:document,parentElement:layoutHost,hidden:false,dataset:{},style:{values:{},setProperty(name,value){this.values[name]=value;}},classList:{add(){}},replaceChildren(){nodes=[];},
    querySelectorAll(){return nodes;},
    set innerHTML(value){nodes=[...value.matchAll(/data-duel-clock-player="([^"]+)"/g)].map(([,id])=>{
      const number={textContent:''},status={textContent:''},overdue={hidden:true},progress={value:'',setAttribute(name,value){this.value=value;}};
      return {dataset:{duelClockPlayer:id},title:'',attributes:{},number,status,overdue,progress,
        setAttribute(name,value){this.attributes[name]=value;},
        querySelector(selector){return selector==='[data-duel-clock-seconds]'?number:selector==='[data-duel-clock-status]'?status:selector==='[data-duel-clock-overdue]'?overdue:progress;}};
    });}};
  const control=mountDuelClock(host,{state,selfId:'alice',document,now:()=>time,
    requestAnimationFrame:callback=>{pending.set(++sequence,callback);return sequence;},cancelAnimationFrame:id=>pending.delete(id),...options});
  return {host,layoutHost,control,document,pending,listeners,
    nodes:()=>nodes,advance(value){time=value;},tick(value){time=value;const callbacks=[...pending.values()];pending.clear();callbacks.forEach(callback=>callback(value));},
    hide(value){document.hidden=value;listeners.get('visibilitychange')?.();}};
}

test('MDPro3-style seconds ceil at boundaries, clamp zero and keep the inactive player budget',()=>{
  assert.deepEqual([duelClockSeconds(1000),duelClockSeconds(999.9),duelClockSeconds(.01),duelClockSeconds(0),duelClockSeconds(-1)],[1,1,1,0,0]);
  const view=duelClockView(snapshot(),1500,'alice');
  assert.equal(view.entries[0].seconds,239);assert.equal(view.entries[0].remaining_ms,238500);
  assert.equal(view.entries[1].seconds,120);assert.equal(view.entries[1].remaining_ms,120000);
  assert.equal(view.entries[0].active,true);assert.equal(view.entries[1].active,false);
});

test('chain response authority can switch clocks independently of turn and viewer perspective',()=>{
  const state=snapshot({active_player:'bob'});
  const view=duelClockView(state,1500,'bob');
  assert.equal(view.entries[0].id,'bob');assert.equal(view.entries[0].side,'near');assert.equal(view.entries[0].seconds,119);
  assert.equal(view.entries[1].id,'alice');assert.equal(view.entries[1].seconds,240);
  assert.equal(view.entries[1].side,'far');
});

test('presentation pause and idle windows spend neither budget and urgency starts at thirty seconds',()=>{
  assert.deepEqual(duelClockView(snapshot({pause_reason:'presentation'}),5000,'alice').entries.map(entry=>entry.seconds),[240,120]);
  assert.deepEqual(duelClockView(snapshot({active_player:null}),5000,'alice').entries.map(entry=>entry.seconds),[240,120]);
  assert.equal(duelClockView(snapshot(),210000,'alice').entries[0].urgent,true);
  assert.equal(duelClockView(snapshot(),209999,'alice').entries[0].urgent,false);
  const expired=duelClockView(snapshot(),999999,'alice').entries[0];
  assert.equal(expired.seconds,0);assert.equal(expired.ratio,0);assert.equal(expired.active,true,'zero display awaits server adjudication');
});

test('disabled, finished and malformed snapshots do not render a timer',()=>{
  for(const state of [{status:'playing',players:[]},snapshot({enabled:false}),{...snapshot(),status:'finished'},snapshot({remaining_ms:{alice:100,bob:NaN}}),snapshot({limit_seconds:0})])
    assert.equal(duelClockView(state,0,'alice'),null);
});

test('every live-duel mode displays the authoritative countdown with the native responder',()=>{
  for(const mode of ['match','custom','ai','ai-vs-ai','practice','cpu','puzzle']){
    const state={...snapshot({enforced:mode==='match'}),mode},view=duelClockView(state,1500,'alice');
    assert.equal(view.entries[0].seconds,239);assert.equal(view.entries[0].active,true);
    assert.equal(view.entries[1].seconds,120);
  }
});

test('operation labels follow the responder, AI state and observer perspective rather than the turn',()=>{
  const state={...snapshot({active_player:'bob'}),turn:1,board:{viewer_side:0},players:[{id:'alice',name:'玩家 A'},{id:'bob',name:'玩家 B',ai:true}]};
  assert.equal(duelOperationStatus(state,'alice').label,'对方正在思考');
  assert.equal(duelOperationStatus({...state,clock:{...state.clock,active_player:'alice'}},'alice').label,'我方正在操作');
  assert.equal(duelOperationStatus(state,'bob').label,'我方正在思考');
  assert.equal(duelOperationStatus({...state,spectator:true},'observer').label,'玩家 B正在思考');
  assert.equal(duelOperationStatus({...state,board:{viewer_side:1}},'controller').label,'我方正在思考');
  assert.equal(duelOperationStatus(state,'alice',{aiPaused:true}).label,'对方AI 已暂停');
  assert.equal(duelOperationStatus(state,'alice',{presenting:true}).kind,'presentation');
  assert.equal(duelOperationStatus(state,'alice',{reconnecting:true}).kind,'paused');
  assert.equal(duelOperationStatus(state,'alice',{reconnecting:true}).label,'正在恢复连接','a local reconnect does not claim the opponent disconnected');
  assert.equal(duelOperationStatus({...state,clock:{...state.clock,active_player:null},prompt:null},'alice',{paused:true}).label,'播放已暂停');
  assert.equal(duelOperationStatus({...state,status:'finished'},'alice'),null);
});

test('compact status keeps the actor and paused countdown readable, and advisory zero does not end play',()=>{
  let activity={};const state={...snapshot({enforced:false}),mode:'practice',prompt:{player:'alice'}},h=harness(state,{compact:true,single:true,activity:()=>activity});
  assert.equal(h.host.dataset.compact,'true');assert.equal(h.nodes()[0].status.textContent,'我方正在操作');
  assert.equal(h.nodes()[0].number.textContent,'04:00');
  h.tick(240000);assert.equal(h.nodes()[0].number.textContent,'00:00');assert.equal(h.nodes()[0].overdue.hidden,false);
  assert.equal(h.host.hidden,false,'an advisory timeout stays visible without ending the duel');
  activity={paused:true};h.tick(241000);assert.equal(h.nodes()[0].status.textContent,'播放已暂停');
  h.control.update({...state,clock:{...state.clock,version:2,sampled_at:1700000241000,active_player:null,pause_reason:'presentation'}});
  h.tick(999999);assert.equal(h.nodes()[0].number.textContent,'04:00');assert.equal(h.nodes()[0].hidden,false);
  h.control.dispose();
  assert.deepEqual([0,1,59,60,300].map(duelClockTime),['00:00','00:01','00:59','01:00','05:00']);
});

test('mount updates visible digits from monotonic elapsed time rather than animation deltas',()=>{
  const h=harness();h.tick(0);h.tick(1501);
  assert.deepEqual(h.nodes().map(node=>node.number.textContent),['239','120']);
  assert.equal(h.nodes()[0].dataset.active,'true');assert.equal(h.nodes()[1].dataset.active,'false');
  h.tick(210000);assert.equal(h.nodes()[0].dataset.urgent,'true');
  assert.equal(h.nodes()[0].attributes['aria-label'],'我方剩余时间：30 秒，正在计时');
  h.control.dispose();assert.equal(h.pending.size,0);assert.equal(h.listeners.size,0);assert.equal(h.host.hidden,true);
});

test('hidden tabs stop rendering but return with server time already elapsed',()=>{
  const h=harness();h.tick(0);h.hide(true);assert.equal(h.pending.size,0);
  h.tick(5000);assert.equal(h.nodes()[0].number.textContent,'240');
  h.hide(false);h.tick(6000);assert.equal(h.nodes()[0].number.textContent,'234');
  h.control.dispose();
});

test('duplicate and older snapshots cannot reset a ticking clock or restore spent time',()=>{
  const h=harness(),initial=snapshot();h.tick(5000);
  assert.equal(h.control.update(initial),false);h.tick(6000);assert.equal(h.nodes()[0].number.textContent,'234');
  assert.equal(h.control.update(snapshot({version:0,sampled_at:1700000009000})),false);
  assert.equal(h.control.update(snapshot({sampled_at:1699999999999})),false);
  assert.equal(h.control.update(snapshot({remaining_ms:{alice:234000,bob:120000},sampled_at:1700000006000})),true);
  h.tick(7000);assert.equal(h.nodes()[0].number.textContent,'233');h.control.dispose();
});

test('a fresh authoritative pause, refill or active-player switch replaces local predictions',()=>{
  const h=harness();h.tick(5000);
  h.control.update(snapshot({version:2,sampled_at:1700000005000,active_player:'bob',remaining_ms:{alice:235000,bob:120000}}));
  h.tick(6000);assert.deepEqual(h.nodes().map(node=>node.number.textContent),['235','119']);
  h.control.update(snapshot({version:3,sampled_at:1700000006000,pause_reason:'presentation',remaining_ms:{alice:240000,bob:119000}}));
  h.tick(15000);assert.deepEqual(h.nodes().map(node=>node.number.textContent),['240','119']);h.control.dispose();
});

test('copying received budgets avoids caller mutation and finished rooms cannot resume from stale data',()=>{
  const state=snapshot(),h=harness(state);state.clock.remaining_ms.alice=500000;h.tick(1000);
  assert.equal(h.nodes()[0].number.textContent,'239');
  h.control.update({...snapshot(),status:'finished',end_reason:'time_limit'});assert.equal(h.host.hidden,true);assert.equal(h.pending.size,0);
  assert.equal(h.control.update(snapshot({version:2,sampled_at:1700000002000})),false);
  assert.equal(h.control.update({...snapshot(),id:'match-B'}),true);assert.equal(h.host.hidden,false);
  h.control.dispose();assert.equal(h.control.update(snapshot()),false);
});

test('one original field timer follows its projected anchor and switches to the chain responder without moving LP plates',()=>{
  let position={normalizedX:.214,normalizedY:.583};
  const h=harness(snapshot(),{single:true,position:()=>position});
  assert.equal(h.host.dataset.single,'true');
  assert.deepEqual(h.nodes().map(node=>node.hidden),[false,true]);
  assert.equal(h.host.style.values['--duel-timer-x'],'21.4%');
  assert.equal(h.layoutHost.style.values['--duel-field-timer-y'],'58.3%');
  h.control.update(snapshot({version:2,active_player:'bob'}));h.tick(1000);
  assert.deepEqual(h.nodes().map(node=>node.hidden),[true,false]);
  assert.equal(h.nodes()[1].number.textContent,'119');
  h.control.update(snapshot({version:3,active_player:null,pause_reason:'presentation'}));
  assert.deepEqual(h.nodes().map(node=>node.hidden),[true,false],'a paused presentation retains its last responder');
  position={normalizedX:.3,normalizedY:.6};h.tick(2000);
  assert.equal(h.host.style.values['--duel-timer-y'],'60%');
  assert.equal(h.layoutHost.style.values['--duel-field-timer-y'],'60%');
  assert.deepEqual(h.nodes().map(node=>node.number.textContent),['240','120']);
  h.control.dispose();assert.equal(h.pending.size,0);
  assert.equal(h.layoutHost.style.values['--duel-field-timer-y'],undefined,'disposing releases the reader height anchor');
});

test('the field dial follows a new paused native prompt and keeps its budget frozen',()=>{
  const h=harness(snapshot(),{single:true});h.tick(4000);
  h.control.update({...snapshot({version:2,sampled_at:1700000004000,active_player:null,pause_reason:'ai',remaining_ms:{alice:236000,bob:120000}}),prompt:{player:'bob'}});
  h.tick(14000);
  assert.deepEqual(h.nodes().map(node=>node.hidden),[true,false]);
  assert.equal(h.nodes()[1].number.textContent,'120');
  assert.equal(h.nodes()[1].dataset.active,'false');
  assert.equal(h.nodes()[1].dataset.paused,'true');
  assert.equal(h.nodes()[1].attributes['aria-label'],'对手剩余时间：120 秒，AI 暂停计时');
  h.control.update({...snapshot({version:3,sampled_at:1700000014000,active_player:'bob',remaining_ms:{alice:236000,bob:120000}}),prompt:{player:'bob'}});
  h.tick(15001);
  assert.equal(h.nodes()[1].number.textContent,'119');
  assert.equal(h.nodes()[1].dataset.paused,'false');
  h.control.dispose();
});

test('a field dial keeps a valid responder visible across malformed or missing actor identifiers',()=>{
  const h=harness(snapshot(),{single:true});
  h.control.update({...snapshot({version:2,active_player:null,pause_reason:'presentation'}),prompt:{player:'bob'}});
  h.control.update({...snapshot({version:3,active_player:'unknown'}),prompt:{player:'unknown'}});
  assert.deepEqual(h.nodes().map(node=>node.hidden),[true,false]);
  h.control.update({...snapshot({version:4,active_player:null}),prompt:null});
  assert.deepEqual(h.nodes().map(node=>node.hidden),[true,false]);
  h.control.dispose();
});

test('a duplicate paused budget accepts a newer prompt context after a clock-only acknowledgement',()=>{
  const initial={...snapshot({active_player:null,pause_reason:'ai'}),revision:10,prompt:{id:'old-alice',player:'alice'}},
    h=harness(initial,{single:true});
  h.advance(5000);
  assert.equal(h.control.update({...initial,revision:11,prompt:{id:'new-bob',player:'bob'},clock:{...initial.clock,remaining_ms:{alice:999000,bob:999000}}}),false);
  assert.deepEqual(h.nodes().map(node=>node.hidden),[true,false]);
  assert.equal(h.nodes()[1].number.textContent,'120','the new prompt cannot replace a rejected budget');
  h.tick(25000);
  assert.equal(h.nodes()[1].number.textContent,'120','the accepted paused budget stays frozen');
  h.control.dispose();
});

test('a duplicate running budget refreshes context without returning already spent time',()=>{
  const initial={...snapshot(),revision:10,prompt:{id:'alice-action',player:'alice'}},h=harness(initial,{single:true});
  h.tick(5000);assert.equal(h.nodes()[0].number.textContent,'235');
  assert.equal(h.control.update({...initial,revision:11,players:[{id:'alice',name:'updated'},{id:'bob'}]}),false);
  assert.equal(h.nodes()[0].number.textContent,'235','context receipt keeps the monotonic budget anchor');
  h.tick(6000);assert.equal(h.nodes()[0].number.textContent,'234');
  assert.equal(h.control.update({...initial,revision:12,clock:{...initial.clock,remaining_ms:{alice:234000,bob:120000},sampled_at:initial.clock.sampled_at+6000}}),true);
  h.tick(7000);assert.equal(h.nodes()[0].number.textContent,'233','a later sample still advances the accepted clock');
  h.control.dispose();
});

test('older public revisions cannot restore the previous responder through a duplicate clock sample',()=>{
  const initial={...snapshot({active_player:null,pause_reason:'presentation'}),revision:10,prompt:{id:'alice-action',player:'alice'}},
    current={...initial,revision:11,prompt:{id:'bob-action',player:'bob'}},h=harness(initial,{single:true});
  assert.equal(h.control.update(current),false);
  assert.deepEqual(h.nodes().map(node=>node.hidden),[true,false]);
  assert.equal(h.control.update(initial),false);
  h.tick(1000);assert.deepEqual(h.nodes().map(node=>node.hidden),[true,false]);
  assert.equal(h.control.update({...initial,revision:undefined}),false,'an unversioned context cannot replace a versioned prompt');
  h.tick(2000);assert.deepEqual(h.nodes().map(node=>node.hidden),[true,false]);
  h.control.dispose();
});
