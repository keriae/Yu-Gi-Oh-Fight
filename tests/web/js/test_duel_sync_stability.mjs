import test from 'node:test';
import assert from 'node:assert/strict';
import {createClientFrameLoop} from '../../../clients/web/client-frame-loop.js';
import {createDuelPresentationClock,mountDuelPresentationSync} from '../../../clients/web/duel-presentation-sync.js';

const settle=async()=>{for(let i=0;i<24;i++)await Promise.resolve();};
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function timers() {
  let time=0,id=0;const pending=new Map();
  return {now:()=>time,setTimeout(callback,delay){pending.set(++id,{at:time+delay,callback});return id;},clearTimeout:id=>pending.delete(id),pending,
    async advance(ms){
      const target=time+ms;
      while(true){
        const next=[...pending].filter(([,entry])=>entry.at<=target).sort((a,b)=>a[1].at-b[1].at)[0];
        if(!next)break;
        time=next[1].at;pending.delete(next[0]);next[1].callback();await settle();
      }
      time=target;await settle();
    },
  };
}

test('a failed frame and a failed error observer cannot stop RAF or accumulate animation catch-up',()=>{
  let sequence=0,failing=true,errors=0;const pending=new Map(),draws=[];
  const loop=createClientFrameLoop(frame=>{draws.push(frame);if(failing)throw new Error('temporary renderer fault');},{
    document:{hidden:false},requestAnimationFrame:callback=>{pending.set(++sequence,callback);return sequence;},cancelAnimationFrame:id=>pending.delete(id),
    onError:()=>{errors++;throw new Error('error view failed');},
  });
  const tick=time=>{const callbacks=[...pending.values()];pending.clear();for(const callback of callbacks)assert.doesNotThrow(()=>callback(time));};
  tick(0);tick(1000);assert.equal(errors,1);assert.equal(pending.size,1);
  failing=false;tick(2000);assert.deepEqual(draws.at(-1),{time:2000,delta:0,reset:true});
  failing=true;tick(3000);assert.equal(errors,2);
  loop.dispose();assert.equal(pending.size,0);
});

test('disposing during a failed frame never schedules a replacement frame',()=>{
  let loop,sequence=0;const pending=new Map();
  loop=createClientFrameLoop(()=>{loop.dispose();throw new Error('departed field');},{
    document:{hidden:false},requestAnimationFrame:callback=>{pending.set(++sequence,callback);return sequence;},cancelAnimationFrame:id=>pending.delete(id),
  });
  const callback=[...pending.values()][0];pending.clear();assert.doesNotThrow(()=>callback(0));assert.equal(pending.size,0);
});

test('presentation clock listener failures cannot prevent the pause gate from reaching the server',async()=>{
  const time=timers(),calls=[];
  const clock=createDuelPresentationClock({...time,onError:()=>{throw new Error('notification unavailable');}});
  clock.subscribe(()=>{throw new Error('playback controls failed');});
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',presentationClock:clock,isBusy:()=>false,...time,
    api:async(...args)=>{calls.push(args);return {completed_revision:args[2].completed_revision};},
  });
  await sync.ready;sync.update({id:'room',revision:2});await settle();
  assert.doesNotThrow(()=>clock.setPaused(true));await settle();
  assert.equal(calls.at(-1)[2].paused,true);assert.equal(sync.acknowledgedRevision,2);
  sync.update({id:'room',revision:3});await time.advance(10000);
  assert.equal(calls.at(-1)[2].completed_revision,2);assert.equal(sync.pending,true);
  assert.doesNotThrow(()=>clock.setSpeed(2));assert.doesNotThrow(()=>clock.setPaused(false));await settle();
  assert.equal(calls.at(-1)[2].completed_revision,3);assert.equal(sync.pending,false);
  await sync.dispose();clock.dispose();assert.equal(time.pending.size,0);
});

test('successful acknowledgments stay accepted when clock, ready, acknowledged and error callbacks throw',async()=>{
  const time=timers(),calls=[];let reported=0;
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',isBusy:()=>false,...time,
    api:async(...args)=>{calls.push(args);return {completed_revision:args[2].completed_revision,clock:{version:calls.length}};},
    onClock:()=>{throw new Error('clock DOM failed');},onReady:()=>{throw new Error('ready DOM failed');},
    onAcknowledged:()=>{throw new Error('ack DOM failed');},onError:()=>{reported++;throw new Error('toast failed');},
  });
  assert.equal(await sync.ready,true);
  sync.update({id:'room',revision:4});await settle();assert.equal(sync.acknowledgedRevision,4);assert.equal(sync.pending,false);
  assert.equal(calls.length,2,'a successful server ACK does not enter a network retry');
  await time.advance(10000);assert.equal(calls.length,3);assert.ok(reported>=3);
  await sync.dispose();assert.equal(time.pending.size,0);
});

test('busy-state observer failures keep renewing without acknowledging unseen presentations',async()=>{
  const time=timers(),calls=[];let failing=true,errors=0;
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',...time,
    isBusy:()=>{if(failing)throw new Error('field state unavailable');return false;},
    api:async(...args)=>{calls.push(args);return {completed_revision:args[2].completed_revision};},
    onError:()=>{errors++;throw new Error('error panel failed');},
  });
  await sync.ready;assert.doesNotThrow(()=>sync.update({id:'room',revision:2}));
  await time.advance(10000);assert.equal(errors,1);assert.equal(calls.at(-1)[2].completed_revision,-1);
  failing=false;await time.advance(50);assert.equal(sync.acknowledgedRevision,2);assert.equal(sync.pending,false);
  await sync.dispose();assert.equal(time.pending.size,0);
});

test('a hung lease POST expires locally, retries the latest completed revision and ignores its late snapshot',async()=>{
  const time=timers(),gate=deferred(),calls=[],clocks=[],errors=[];
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',isBusy:()=>false,...time,
    api:(...args)=>{calls.push(args);return calls.length===1?gate.promise:Promise.resolve({completed_revision:args[2].completed_revision,clock:{version:2}});},
    onClock:value=>clocks.push(value),onError:error=>errors.push(error.name),
  });
  await settle();sync.update({id:'room',revision:4});
  await time.advance(10000);assert.equal(await sync.ready,false);assert.equal(calls[0][3].signal.aborted,true);
  assert.deepEqual(errors,['TimeoutError']);assert.equal(calls.length,1);
  await time.advance(1000);assert.equal(calls.length,2);assert.equal(calls[1][2].completed_revision,4);
  assert.equal(sync.pending,false);assert.equal(sync.acknowledgedRevision,4);
  gate.resolve({completed_revision:99,clock:{version:99}});await settle();assert.deepEqual(clocks,[{version:2}]);
  await sync.dispose();assert.equal(time.pending.size,0);
});

test('leaving a hung registration aborts immediately and releases within bounded time even if transport ignores cancellation',async()=>{
  const time=timers(),gate=deferred(),calls=[],clocks=[];
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',isBusy:()=>false,...time,
    api:(...args)=>{calls.push(args);return args[1]==='POST'?gate.promise:Promise.resolve({released:true});},
    onClock:value=>clocks.push(value),
  });
  await settle();const released=sync.dispose();assert.equal(calls[0][3].signal.aborted,true);
  await time.advance(10000);await released;
  assert.deepEqual(calls.map(call=>call[1]),['POST','DELETE']);assert.equal(time.pending.size,0);
  gate.resolve({completed_revision:7,clock:{version:7}});await settle();
  assert.deepEqual(calls.map(call=>call[1]),['POST','DELETE','DELETE'],'late registration is cleaned again after it actually settles');
  assert.deepEqual(clocks,[]);assert.equal(time.pending.size,0);
});

test('an older timed-out heartbeat cannot revive a released lease after a newer POST succeeded',async()=>{
  const time=timers(),gate=deferred(),calls=[];
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',isBusy:()=>false,...time,
    api:(...args)=>{calls.push(args);return calls.length===1?gate.promise:Promise.resolve({completed_revision:args[2].completed_revision});},
  });
  await settle();sync.update({id:'room',revision:2});await time.advance(11000);
  assert.equal(sync.pending,false);await sync.dispose();assert.deepEqual(calls.map(call=>call[1]),['POST','POST','DELETE']);
  gate.resolve({completed_revision:-1});await settle();
  assert.deepEqual(calls.map(call=>call[1]),['POST','POST','DELETE','DELETE']);assert.equal(time.pending.size,0);
});

test('lease release itself cannot keep disposal pending forever while offline',async()=>{
  const time=timers(),calls=[];
  const sync=mountDuelPresentationSync({duelId:'room',clientId:'tab',isBusy:()=>false,...time,
    api:(...args)=>{calls.push(args);return args[1]==='DELETE'?new Promise(()=>{}):Promise.resolve();},
  });
  await sync.ready;const released=sync.dispose();await settle();
  await time.advance(10000);await released;assert.equal(calls.at(-1)[3].signal.aborted,true);assert.equal(time.pending.size,0);
});
