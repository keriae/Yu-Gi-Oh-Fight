/** Only actual decision intervals consume the local responder's timer view. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mountDuelClock} from '../../../clients/web/duel-clock.js';

const snapshot=(clock={},state={})=>({id:'duel-clock',revision:1,status:'playing',turn:1,
  players:[{id:'A'},{id:'B'}],prompt:{id:'prompt-1',player:'A',controller:'A'},
  clock:{enabled:true,enforced:true,limit_seconds:300,remaining_ms:{A:300000,B:120000},
    active_player:'A',version:1,sampled_at:1000,pause_reason:null,...clock},...state});

function fixture(state=snapshot(),initial={}) {
  let now=0,nodes=[],activity=initial.activity||{},ready=initial.ready??true,sequence=0;
  const frames=new Map(),document={hidden:false,addEventListener(){},removeEventListener(){}};
  const host={ownerDocument:document,dataset:{},hidden:false,classList:{add(){}},style:{setProperty(){}},
    replaceChildren(){nodes=[];},querySelectorAll(){return nodes;},
    set innerHTML(markup){nodes=[...markup.matchAll(/data-duel-clock-player="([^"]+)"/g)].map(([,id])=>{
      const number={textContent:''},status={textContent:''},overdue={hidden:true},ring={setAttribute(){}};
      return {dataset:{duelClockPlayer:id},number,status,overdue,setAttribute(){},
        querySelector(selector){return selector==='[data-duel-clock-seconds]'?number:
          selector==='[data-duel-clock-status]'?status:selector==='[data-duel-clock-overdue]'?overdue:ring;}};
    });}};
  const clock=mountDuelClock(host,{state,selfId:'A',compact:true,document,now:()=>now,
    activity:()=>activity,isDecisionReady:()=>ready,
    requestAnimationFrame:callback=>{frames.set(++sequence,callback);return sequence;},
    cancelAnimationFrame:id=>frames.delete(id)});
  return {clock,host,node:id=>nodes.find(node=>node.dataset.duelClockPlayer===id),
    tick(value){now=value;const pending=[...frames.values()];frames.clear();pending.forEach(frame=>frame(value));},
    activity(value){activity=value;},ready(value){ready=value;},
    repaint(){clock.update(state);},
    update(next){state=next;return clock.update(next);}};
}

test('an animation longer than ten seconds leaves decision time intact and resumes from its completion',()=>{
  const h=fixture(snapshot(),{activity:{presenting:true},ready:false});
  h.tick(20000);
  assert.equal(h.node('A').number.textContent,'05:00');
  assert.equal(h.node('A').dataset.active,'false');
  assert.match(h.node('A').status.textContent,/等待演出结束/);
  h.activity({});h.ready(true);h.repaint();
  h.tick(23000);
  assert.equal(h.node('A').number.textContent,'04:57');
  assert.equal(h.node('A').dataset.active,'true');
  h.clock.dispose();
});

test('repeated freeze and resume intervals accumulate only actual decision elapsed across duplicate samples',()=>{
  const h=fixture();
  h.tick(2000);assert.equal(h.node('A').number.textContent,'04:58');
  h.activity({paused:true});h.repaint();h.tick(12000);
  assert.equal(h.node('A').number.textContent,'04:58');
  h.activity({});h.repaint();h.tick(13000);
  assert.equal(h.node('A').number.textContent,'04:57');
  h.activity({loading:true});h.repaint();
  h.update({...snapshot(),revision:2});
  h.tick(50000);assert.equal(h.node('A').number.textContent,'04:57');
  h.activity({});h.repaint();h.tick(54000);
  assert.equal(h.node('A').number.textContent,'04:53');
  assert.equal(h.update(snapshot({version:2,sampled_at:54000,remaining_ms:{A:293000,B:120000}})),true);
  h.tick(55000);assert.equal(h.node('A').number.textContent,'04:52');
  h.clock.dispose();
});

test('a slow initial acknowledgment cannot charge the interval before the responder is decision-ready',()=>{
  const h=fixture(snapshot(),{ready:false});
  h.tick(15000);assert.equal(h.node('A').number.textContent,'05:00');
  h.update(snapshot({version:2,sampled_at:15000}));
  h.tick(18000);assert.equal(h.node('A').number.textContent,'05:00');
  h.ready(true);h.repaint();h.tick(21000);
  assert.equal(h.node('A').number.textContent,'04:57');
  h.clock.dispose();
});

test('opponent decision time continues while this browser is loading or rendering',()=>{
  const state=snapshot({active_player:'B'},{prompt:{id:'opponent',player:'B',controller:'B'}}),
    h=fixture(state,{activity:{presenting:true,loading:true,submitting:true},ready:false});
  h.tick(15000);
  assert.equal(h.node('A').number.textContent,'05:00');
  assert.equal(h.node('B').number.textContent,'01:45');
  assert.equal(h.node('B').dataset.active,'true');
  h.clock.dispose();
});

test('an owned AI responder freezes for its controller while spectators keep the authoritative clock',()=>{
  const controlled=snapshot({active_player:'B'},{players:[{id:'A'},{id:'B',ai:true}],
    prompt:{id:'owned-ai',player:'B',controller:'A'}}),h=fixture(controlled,{ready:false});
  h.tick(20000);assert.equal(h.node('B').number.textContent,'02:00');
  h.ready(true);h.repaint();h.tick(23000);
  assert.equal(h.node('B').number.textContent,'01:57');
  h.clock.dispose();
  const observer=fixture({...controlled,spectator:true},{activity:{presenting:true},ready:false});
  observer.tick(10000);assert.equal(observer.node('B').number.textContent,'01:50');
  observer.clock.dispose();
});

test('submission and rejection reconcile the returned server budget without charging waiting twice',()=>{
  const h=fixture();h.tick(2000);
  h.activity({submitting:true});h.repaint();h.tick(22000);
  assert.equal(h.node('A').number.textContent,'04:58');
  assert.equal(h.node('A').dataset.active,'false');
  h.activity({});
  h.update(snapshot({version:2,sampled_at:22000,remaining_ms:{A:298000,B:120000}}));
  h.tick(24000);assert.equal(h.node('A').number.textContent,'04:56');
  h.update(snapshot({version:2,sampled_at:24000,remaining_ms:{A:296000,B:120000}}));
  assert.equal(h.node('A').number.textContent,'04:56');
  h.tick(25000);assert.equal(h.node('A').number.textContent,'04:55');
  h.clock.dispose();
});

test('fresh authoritative pauses and refunds replace the local estimate once and old samples cannot restore time',()=>{
  const h=fixture();h.tick(2000);
  h.ready(false);
  const paused=snapshot({version:2,sampled_at:2000,pause_reason:'presentation',active_player:null,
    remaining_ms:{A:298000,B:120000}});
  h.update(paused);h.tick(20000);assert.equal(h.node('A').number.textContent,'04:58');
  h.update(snapshot({version:3,sampled_at:20000,remaining_ms:{A:300000,B:120000}}));
  h.tick(25000);assert.equal(h.node('A').number.textContent,'05:00');
  h.ready(true);h.repaint();h.tick(28000);
  assert.equal(h.node('A').number.textContent,'04:57');
  assert.equal(h.update(paused),false);
  assert.equal(h.node('A').number.textContent,'04:57');
  h.clock.dispose();
});

test('ordinary in-flight heartbeat activity does not pause an already decision-ready responder',()=>{
  const h=fixture(snapshot(),{activity:{syncPending:true},ready:true});
  h.tick(10000);assert.equal(h.node('A').number.textContent,'04:50');
  h.update(snapshot({sampled_at:10000,remaining_ms:{A:290000,B:120000}}));
  h.tick(12000);assert.equal(h.node('A').number.textContent,'04:48');
  assert.equal(h.node('A').dataset.active,'true');
  h.clock.dispose();
});

test('loading, rendering, playback pause and connection recovery freeze the local display',()=>{
  for(const activity of [{loading:true},{presenting:true},{paused:true},{reconnecting:true}]) {
    const h=fixture(snapshot(),{activity});
    h.tick(15000);assert.equal(h.node('A').number.textContent,'05:00');
    assert.equal(h.node('A').dataset.active,'false');
    h.clock.dispose();
  }
});

test('freezing an advisory zero never revives time; only a fresh authoritative turn budget does',()=>{
  const h=fixture(snapshot({enforced:false,remaining_ms:{A:1000,B:120000}}));
  h.tick(1000);assert.equal(h.node('A').number.textContent,'00:00');
  h.activity({presenting:true});h.repaint();h.tick(20000);
  assert.equal(h.node('A').number.textContent,'00:00');
  h.update(snapshot({enforced:false,version:2,sampled_at:20000,remaining_ms:{A:0,B:120000}}));
  assert.equal(h.node('A').number.textContent,'00:00');
  h.activity({});h.update(snapshot({enforced:false,version:3,sampled_at:20001},{turn:2}));
  assert.equal(h.node('A').number.textContent,'05:00');
  h.clock.dispose();
});
