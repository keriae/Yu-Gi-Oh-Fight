import test from 'node:test';
import assert from 'node:assert/strict';
import {createDuelPresentationClock,mountDuelPresentationSync} from '../../../clients/web/duel-presentation-sync.js';
const settle=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
function clock() {
  let now=0,id=0;const timers=new Map();
  return {now:()=>now,setTimeout(callback,delay){timers.set(++id,{callback,at:now+delay});return id;},clearTimeout:id=>timers.delete(id),
    async advance(ms){now+=ms;const entry=[...timers].find(([,timer])=>timer.at<=now);if(entry){timers.delete(entry[0]);entry[1].callback();}await settle();},timers};
}
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};

test('lease heartbeats never acknowledge a received revision before all browser presentations finish',async()=>{
  const time=clock(),calls=[],acknowledgments=[];let busy=true,readyCount=0;
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',api:async(...args)=>{calls.push(args);return {completed_revision:args[2].completed_revision};},isBusy:()=>busy,onReady:()=>readyCount++,onAcknowledged:revision=>acknowledgments.push({revision,pending:sync.pending}),...time});
  await sync.ready;assert.deepEqual(calls[0].slice(0,3),['/api/duels/room/presentation','POST',{client_id:'tab',completed_revision:-1}]);
  assert.equal(calls[0][3].timeoutMs,10000);assert.ok(calls[0][3].signal instanceof AbortSignal);
  assert.equal(readyCount,1);
  sync.update({id:'room',revision:2});await time.advance(10000);
  assert.equal(calls.at(-1)[2].completed_revision,-1);assert.equal(sync.completedRevision,-1);
  busy=false;await time.advance(50);assert.equal(calls.at(-1)[2].completed_revision,2);assert.equal(sync.acknowledgedRevision,2);
  assert.deepEqual(acknowledgments,[{revision:2,pending:false}]);
  const count=calls.length;sync.update({id:'room',revision:2});await settle();assert.equal(calls.length,count);
  busy=true;sync.update({id:'room',revision:3});await time.advance(10000);assert.equal(calls.at(-1)[2].completed_revision,2);
  busy=false;await time.advance(50);assert.equal(calls.at(-1)[2].completed_revision,3);
  await sync.dispose();assert.equal(calls.at(-1)[1],'DELETE');assert.equal(time.timers.size,0);
});

test('new revisions coalesce behind a pending POST and cannot regress the acknowledged revision',async()=>{
  const time=clock(),calls=[],gate=deferred();let busy=false,first=true;
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',api:(...args)=>{calls.push(args);if(first){first=false;return gate.promise;}return Promise.resolve({completed_revision:args[2].completed_revision});},isBusy:()=>busy,...time});
  await settle();sync.update({id:'room',revision:4});sync.update({id:'room',revision:5});sync.update({id:'room',revision:3});await settle();assert.equal(calls.length,1);
  gate.resolve({completed_revision:-1});await sync.ready;await settle();assert.equal(calls.length,2);assert.equal(calls[1][2].completed_revision,5);assert.equal(sync.acknowledgedRevision,5);
  assert.equal(sync.pending,false);await sync.dispose();
});

test('temporary network errors retry the completed revision without marking a later busy revision done',async()=>{
  const time=clock(),calls=[],errors=[];let fail=true,busy=false;
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',api:async(...args)=>{calls.push(args);if(args[1]==='POST'&&fail)throw new Error('offline');return {completed_revision:args[2].completed_revision};},isBusy:()=>busy,onError:e=>errors.push(e.message),...time});
  assert.equal(await sync.ready,false);sync.update({id:'room',revision:1});await time.advance(500);assert.equal(calls.length,1);
  fail=false;await time.advance(500);assert.equal(calls.at(-1)[2].completed_revision,1);assert.equal(sync.acknowledgedRevision,1);assert.deepEqual(errors,['offline']);
  busy=true;sync.update({id:'room',revision:2});await time.advance(10000);assert.equal(calls.at(-1)[2].completed_revision,1);
  await sync.dispose();
});

test('leaving during registration releases after the POST finishes and cannot resurrect its lease',async()=>{
  const time=clock(),gate=deferred(),calls=[],clocks=[];
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',api:(...args)=>{calls.push(args);return args[1]==='POST'?gate.promise:Promise.resolve();},isBusy:()=>false,onClock:value=>clocks.push(value),...time});
  await settle();const release=sync.dispose();sync.update({id:'room',revision:7});await time.advance(9999);assert.equal(calls.length,1);
  gate.resolve({clock:{enabled:true,version:2}});await release;assert.deepEqual(calls.map(call=>call[1]),['POST','DELETE']);assert.equal(time.timers.size,0);
  assert.deepEqual(clocks,[],'late registration cannot repaint the departed room clock');
  await sync.dispose();assert.equal(calls.length,2);
});

test('presentation ACK and heartbeat clock snapshots reach the display without a new engine revision',async()=>{
  const time=clock(),clocks=[],events=[];let sequence=0;
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',isBusy:()=>false,
    api:async(_path,method,body)=>method==='POST'?{completed_revision:body.completed_revision,clock:{enabled:true,version:++sequence,pause_reason:sequence===1?'presentation':null}}:{released:true},
    onClock:value=>{clocks.push(value);events.push('clock');},onReady:()=>events.push('ready'),...time});
  await sync.ready;assert.deepEqual(events,['clock','ready']);assert.equal(clocks[0].pause_reason,'presentation');
  sync.update({id:'room',revision:1});await settle();assert.equal(clocks.length,2);assert.equal(clocks[1].pause_reason,null);
  sync.update({id:'room',revision:1});await settle();assert.equal(clocks.length,2);
  await time.advance(10000);assert.equal(clocks.length,3);assert.equal(sync.acknowledgedRevision,1);
  await sync.dispose();assert.equal(clocks.length,3,'lease release has no live clock to display');
});

test('a stale account room and invalid snapshots never complete the lease for the current duel',async()=>{
  const time=clock(),calls=[];
  const sync=mountDuelPresentationSync({duelId:'current',clientId:'tab',api:async(...args)=>{calls.push(args);return {completed_revision:args[2].completed_revision};},isBusy:()=>false,...time});
  await sync.ready;sync.update({id:'old',revision:99});sync.update({id:'current',revision:NaN});sync.update({id:'current',revision:-1});await settle();assert.equal(calls.length,1);
  sync.update({id:'current',revision:0});await settle();assert.equal(calls.at(-1)[2].completed_revision,0);await sync.dispose();
});

test('a successful HTTP response that clamps a future revision is not mistaken for its animation acknowledgment',async()=>{
  const time=clock();let accepted=2,notifications=0;
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',api:async(_path,method,body)=>({completed_revision:method==='POST'?Math.min(body.completed_revision,accepted):-1}),isBusy:()=>false,onAcknowledged:()=>notifications++,...time});
  await sync.ready;sync.update({id:'room',revision:3});await settle();assert.equal(sync.acknowledgedRevision,2);assert.equal(sync.pending,true);assert.equal(notifications,0);
  accepted=3;await time.advance(1000);assert.equal(sync.acknowledgedRevision,3);assert.equal(sync.pending,false);assert.equal(notifications,1);
  await sync.dispose();
});

test('missing or invalid ACK revisions stay pending until a valid retry confirms the presentation',async()=>{
  for(const invalid of [undefined,'3',-2,3.5]) {
    const time=clock(),errors=[],acknowledgments=[],clocks=[];let fail=true;
    const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',isBusy:()=>false,
      api:async(_path,method,body)=>method==='POST'&&body.completed_revision>=0&&fail
        ?{completed_revision:invalid,clock:{version:'invalid'}}:{completed_revision:body.completed_revision},
      onError:error=>errors.push(error.message),onAcknowledged:revision=>acknowledgments.push(revision),onClock:value=>clocks.push(value),...time});
    await sync.ready;sync.update({id:'room',revision:3});await settle();
    assert.equal(sync.completedRevision,3);assert.equal(sync.acknowledgedRevision,-1);assert.equal(sync.pending,true);
    assert.equal(errors.length,1);assert.deepEqual(acknowledgments,[]);assert.deepEqual(clocks,[]);
    fail=false;await time.advance(1000);
    assert.equal(sync.acknowledgedRevision,3);assert.equal(sync.pending,false);assert.deepEqual(acknowledgments,[3]);
    await sync.dispose();
  }
});

test('presentation acceleration preserves elapsed time and Stop lets the current animation complete',async()=>{
  const time=clock(),presentation=createDuelPresentationClock(time),changes=[];
  const off=presentation.subscribe(value=>changes.push(value));
  await time.advance(100);assert.equal(presentation.now(),100);
  presentation.setSpeed(2.5);assert.equal(presentation.now(),100);
  await time.advance(40);assert.equal(presentation.now(),200);
  presentation.setPaused(true);await time.advance(100);
  assert.equal(presentation.now(),450,'Stop gates the next package, not its running animation clock');
  presentation.setSpeed(1);assert.equal(presentation.now(),450);
  await time.advance(50);assert.equal(presentation.now(),500);
  presentation.setPaused(false);assert.equal(presentation.now(),500);
  assert.deepEqual(changes,[{paused:false,speed:2.5},{paused:true,speed:2.5},{paused:true,speed:1},{paused:false,speed:1}]);
  assert.throws(()=>presentation.setSpeed(0),TypeError);assert.throws(()=>presentation.setPaused(1),TypeError);
  off();presentation.dispose();
});

test('in-flight presentation timers reschedule without restarting when the fractional speed changes',async()=>{
  const time=clock(),presentation=createDuelPresentationClock(time);let finished=0;
  presentation.setTimeout(()=>finished++,1000);
  await time.advance(400);assert.equal(finished,0);
  presentation.setSpeed(2.5);await time.advance(239);assert.equal(finished,0);
  await time.advance(1);assert.equal(finished,1);assert.equal(presentation.now(),1000);
  presentation.setPaused(true);presentation.setTimeout(()=>finished++,500);
  await time.advance(200);assert.equal(finished,2,'an already active cutin can finish while Stop is selected');
  presentation.setTimeout(()=>finished++,1000);presentation.dispose();
  assert.equal(time.timers.size,0);await time.advance(10000);assert.equal(finished,2);
});

test('Stop heartbeats hold an already completed ACK and resume confirms only the fully presented latest revision',async()=>{
  const time=clock(),presentation=createDuelPresentationClock(time),calls=[];let busy=false;
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',presentationClock:presentation,api:async(...args)=>{calls.push(args);return {completed_revision:args[2].completed_revision};},isBusy:()=>busy,...time});
  await sync.ready;assert.equal(calls[0][2].paused,false);
  sync.update({id:'room',revision:2});await settle();assert.equal(sync.acknowledgedRevision,2);
  presentation.setPaused(true);await settle();assert.equal(sync.pending,true);
  assert.deepEqual(calls.at(-1)[2],{client_id:'tab',completed_revision:2,paused:true});
  sync.update({id:'room',revision:3});await time.advance(10000);
  assert.deepEqual(calls.at(-1)[2],{client_id:'tab',completed_revision:2,paused:true});
  assert.equal(sync.completedRevision,2);
  busy=true;presentation.setPaused(false);await settle();
  assert.deepEqual(calls.at(-1)[2],{client_id:'tab',completed_revision:2,paused:false});
  assert.equal(sync.pending,true);
  busy=false;await time.advance(50);assert.equal(sync.acknowledgedRevision,3);assert.equal(sync.pending,false);
  await sync.dispose();presentation.dispose();assert.equal(time.timers.size,0);
});

test('pause changes coalesce behind an in-flight registration and are retained across an offline retry',async()=>{
  const time=clock(),presentation=createDuelPresentationClock(time),gate=deferred(),calls=[];let first=true,fail=true;
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',presentationClock:presentation,isBusy:()=>false,api:(...args)=>{
    calls.push(args);if(first){first=false;return gate.promise;}
    if(args[1]==='POST'&&fail)return Promise.reject(new Error('offline'));
    return Promise.resolve({completed_revision:args[2].completed_revision});
  },...time});
  await settle();presentation.setPaused(true);sync.update({id:'room',revision:4});
  assert.equal(calls.length,1);gate.resolve({completed_revision:-1});await sync.ready;await settle();
  assert.equal(calls.at(-1)[2].paused,true);assert.equal(sync.completedRevision,-1);
  fail=false;await time.advance(1000);assert.equal(calls.at(-1)[2].paused,true);assert.equal(sync.completedRevision,-1);
  presentation.setPaused(false);await settle();assert.equal(calls.at(-1)[2].completed_revision,4);
  assert.equal(calls.at(-1)[2].paused,false);assert.equal(sync.pending,false);
  await sync.dispose();presentation.dispose();assert.equal(calls.at(-1)[1],'DELETE');assert.equal(time.timers.size,0);
});
