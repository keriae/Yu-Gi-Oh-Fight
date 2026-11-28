/** Idle signed-in tabs renew capacity without changing native duel state. */
import test from 'node:test';
import {assert,copy,deferred,harness,humanDuel,settleDuelUI} from './helpers/client-harness.mjs';

function timer(h,delay) {
  const entry=[...h.timers.entries()].find(([,value])=>value.delay===delay);
  assert.ok(entry,`expected ${delay}ms timer`);
  h.timers.delete(entry[0]);return entry[1].fn();
}
function events(h) {
  const listeners=new Map();
  const add=(type,fn)=>{if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type).add(fn);};
  const remove=(type,fn)=>listeners.get(type)?.delete(fn);
  h.context.window.addEventListener=add;h.context.window.removeEventListener=remove;
  h.context.document.addEventListener=add;h.context.document.removeEventListener=remove;
  h.context.navigator={onLine:true};
  return {listeners,emit:type=>{for(const fn of [...listeners.get(type)||[]])fn();}};
}

test('idle heartbeats have a transport deadline, deduplicate start and release timers on account cleanup',async()=>{
  const h=harness(),listeners=events(h),calls=[];
  h.override('api',async(path,method,body,options)=>calls.push({path,method,body,timeout:options.timeoutMs}));
  h.context.startOnlinePresence();h.context.startOnlinePresence();
  assert.equal([...h.timers.values()].filter(value=>value.delay===30000).length,1);
  await timer(h,30000);
  assert.deepEqual(calls.map(value=>({...value,body:JSON.parse(JSON.stringify(value.body))})),
    [{path:'/api/presence',method:'POST',body:{},timeout:10000}]);
  h.clearAccountState();
  assert.ok(![...h.timers.values()].some(value=>value.delay===30000));
  for(const type of ['online','visibilitychange'])assert.equal(listeners.listeners.get(type).size,0);
});

test('capacity failures notify once and retry without destroying a valid login',async()=>{
  const h=harness();events(h);let calls=0;
  h.override('api',async()=>{if(++calls<3)throw Object.assign(new Error('服务器在线人数已满'),{status:503});});
  h.context.startOnlinePresence();await timer(h,30000);await timer(h,10000);
  assert.equal(h.messages.length,1);assert.equal(h.S.user.id,'A');
  await timer(h,10000);assert.equal(calls,3);
  assert.ok([...h.timers.values()].some(value=>value.delay===30000));
  h.context.stopOnlinePresence();
});

test('offline tabs skip heartbeats and returning online or visible refreshes immediately',async()=>{
  const h=harness(),listeners=events(h),calls=[];
  h.override('api',async()=>calls.push('heartbeat'));
  h.context.navigator.onLine=false;h.context.startOnlinePresence();await timer(h,30000);
  assert.deepEqual(calls,[]);
  h.context.navigator.onLine=true;listeners.emit('online');await timer(h,0);
  h.context.document.visibilityState='hidden';listeners.emit('visibilitychange');
  assert.ok(![...h.timers.values()].some(value=>value.delay===0));
  h.context.document.visibilityState='visible';listeners.emit('visibilitychange');await timer(h,0);
  assert.deepEqual(calls,['heartbeat','heartbeat']);h.context.stopOnlinePresence();
});

test('an old heartbeat cannot schedule work after account replacement or a newer foreground refresh',async()=>{
  const h=harness(),listeners=events(h),requests=[];
  h.context.fetch=async(path,init)=>new Promise((resolve,reject)=>{
    requests.push({resolve,signal:init.signal});
    init.signal.addEventListener('abort',()=>reject(Object.assign(new Error('canceled'),{name:'AbortError'})),{once:true});
  });
  h.context.startOnlinePresence();const old=timer(h,30000);await settleDuelUI();
  listeners.emit('online');const fresh=timer(h,0);await settleDuelUI();
  assert.equal(requests[0].signal.aborted,true);
  h.clearAccountState();await old;await fresh;
  assert.equal(requests[1].signal.aborted,true);
  assert.ok(![...h.timers.values()].some(value=>[0,10000,30000].includes(value.delay)));
});

test('an expired login heartbeat returns to login and stops capacity renewal',async()=>{
  const h=harness();events(h);
  h.context.fetch=async()=>({ok:false,status:401,json:async()=>({error:'请先登录'})});
  h.context.startOnlinePresence();await timer(h,30000);
  assert.equal(h.S.user,null);assert.equal(h.S.route,'login');
  assert.ok(![...h.timers.values()].some(value=>[10000,30000].includes(value.delay)));
});

test('a failed logout preserves the login and restores idle heartbeats without resending logout',async()=>{
  const h=harness(),calls=[];events(h);h.S.route='home';let work;
  const unavailable=Object.assign(new Error('临时不可用'),{status:503});
  h.override('run',action=>(work=action()));
  h.override('api',async(path,method,body,options)=>{
    calls.push({path,timeout:options.timeoutMs});
    if(path==='/api/auth/logout')throw unavailable;
    return {};
  });
  h.context.startOnlinePresence();h.requestLogout();
  await assert.rejects(work,error=>error===unavailable);
  assert.equal(h.S.user.id,'A');assert.equal(h.S.route,'home');
  await timer(h,30000);
  assert.deepEqual(calls,[{path:'/api/auth/logout',timeout:30000},{path:'/api/presence',timeout:10000}]);
  h.context.stopOnlinePresence();
});

test('a logout deadline remounts the same duel with a live clock and restores its full state subscription',async()=>{
  const h=harness(),calls=[],mounted=[],works=[];events(h);humanDuel(h);
  const before=copy(h.S.duel);
  h.override('render',h.render);
  for(const name of ['captureRenderedPage','applyClientResourceSettings','fitClientStage','bindPage','updateDuelDOM'])h.override(name,()=>{});
  h.override('mountDuelCutins',()=>({dispose(){}}));h.override('bindNativeDuelControls',()=>({dispose(){}}));
  h.context.__loadScene=async()=>({mountDuelScene(host,options){
    mounted.push(options);
    return {ready:Promise.resolve(),update(){},setSelection(){},dispose(){}};
  }});
  await h.mountScene();const oldClock=mounted[0].presentationClock;
  oldClock.setPaused(true);
  h.override('run',action=>{const work=action();works.push(work);return work;});
  h.context.fetch=async(path,init)=>{
    calls.push(path);
    if(path==='/api/auth/logout')return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>
      reject(Object.assign(new Error('deadline'),{name:'AbortError'})),{once:true}));
    return {ok:true,status:200,json:async()=>copy(h.S.duel)};
  };
  try {
    h.context.startOnlinePresence();h.requestLogout();
    const failure=assert.rejects(works[0],{name:'TimeoutError'});timer(h,30000);await failure;
    await settleDuelUI();await Promise.all(works.slice(1));
    assert.equal(h.S.user.id,'A');assert.deepEqual(copy(h.S.duel),before);assert.equal(h.S.route,'duel');
    assert.equal(mounted.length,2);assert.notEqual(mounted[1].presentationClock,oldClock);
    assert.equal(oldClock.setPaused(false),false,'the old scene clock was released');
    assert.equal(mounted[1].presentationClock,h.context.ensureDuelPresentationClock());
    assert.equal(h.S.duelConnection,'reconnecting');
    await timer(h,0);assert.equal(h.S.duelConnection,'connected');
    assert.deepEqual(calls,['/api/auth/logout','/api/duels/room-A?compact=1&delta=1']);
    assert.ok([...h.timers.values()].some(value=>value.delay===30000));
  }finally{h.context.stopOnlinePresence();h.stopDuelPoll();h.context.disposeDuelPresentationClock();}
});

test('a failed logout also resumes a terminal room while its result presentation is pending',async()=>{
  const h=harness();events(h);humanDuel(h);let work,rendered=0;
  h.S.duel={...copy(h.S.duel),revision:2,status:'finished',prompt:null};
  h.override('duelRenderPending',true);h.override('render',()=>{rendered++;});
  h.override('run',action=>(work=action()));
  h.override('api',async()=>{throw Object.assign(new Error('network unavailable'),{status:503});});
  try {
    h.requestLogout();await assert.rejects(work,error=>error.status===503);
    assert.equal(h.S.user.id,'A');assert.equal(h.S.duel.status,'finished');assert.equal(rendered,1);
    assert.ok([...h.timers.values()].some(value=>value.delay===0),'terminal presentation recovery must retain the full snapshot subscription');
    assert.ok([...h.timers.values()].some(value=>value.delay===30000));
  }finally{h.context.stopOnlinePresence();h.stopDuelPoll();}
});

test('a logout belonging to a replaced account cannot restore old heartbeats or clear the new login',async()=>{
  for(const ok of [false,true]) {
    const h=harness(),pending=deferred();events(h);h.S.route='home';let work;
    h.override('run',action=>(work=action()));h.context.fetch=()=>pending.promise;
    h.context.startOnlinePresence();h.requestLogout();
    h.switchAccount('B');
    const replacement=h.S.user;
    const checked=ok?work:assert.rejects(work,error=>error.status===503);
    pending.resolve({ok,status:ok?200:503,json:async()=>({error:'late response'})});await checked;
    assert.equal(h.S.user,replacement);assert.equal(h.S.route,'home');
    assert.ok(![...h.timers.values()].some(value=>[0,10000,30000].includes(value.delay)));
  }
});

test('an already expired logout completes locally without reviving its online lease',async()=>{
  const h=harness();events(h);h.S.route='home';let work;
  h.override('run',action=>(work=action()));
  h.context.fetch=async()=>({ok:false,status:401,json:async()=>({error:'请先登录'})});
  h.context.startOnlinePresence();h.requestLogout();await work;
  assert.equal(h.S.user,null);assert.equal(h.S.route,'login');
  assert.ok(![...h.timers.values()].some(value=>[10000,30000].includes(value.delay)));
});
