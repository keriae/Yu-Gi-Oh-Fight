/** Recover transport and GPU failures without replaying native commands. */
import test from 'node:test';
import {assert,copy,deferred,duelSyncModule,harness,humanDuel,localConfig,settleDuelUI} from './helpers/client-harness.mjs';

function timer(h,delay) {
  const entry=[...h.timers.entries()].find(([,value])=>value.delay===delay);
  assert.ok(entry,`expected ${delay}ms timer`);
  h.timers.delete(entry[0]);return entry[1].fn();
}
const response=value=>({ok:true,status:200,json:async()=>value});
const proxyFailure=()=>({ok:false,status:503,json:async()=>{throw new SyntaxError('not JSON');}});
function browserEvents(h) {
  const listeners=new Map();
  const add=(type,fn)=>{if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type).add(fn);};
  const remove=(type,fn)=>listeners.get(type)?.delete(fn);
  h.context.window.addEventListener=add;h.context.window.removeEventListener=remove;
  h.context.document.addEventListener=add;h.context.document.removeEventListener=remove;
  h.context.navigator={onLine:true};
  return {listeners,emit:type=>{for(const fn of [...listeners.get(type)||[]])fn();}};
}

test('restarting a subscription aborts the old request and its late higher revision cannot fork the new poll',async()=>{
  const h=harness(),old=deferred(),calls=[];humanDuel(h);
  h.context.fetch=async(path,init)=>{
    calls.push({path,signal:init.signal});
    return calls.length===1?old.promise:response({...copy(h.S.duel),revision:2});
  };
  try {
    h.startDuelPoll();const pending=timer(h,0);await settleDuelUI();
    h.startDuelPoll();assert.equal(calls[0].signal.aborted,true);
    await timer(h,0);
    old.resolve(response({...copy(h.S.duel),revision:99}));await pending;
    assert.equal(h.S.duel.revision,2);
    assert.equal([...h.timers.values()].filter(value=>value.delay===1000).length,1);
  }finally{h.stopDuelPoll();}
});

test('returning online or to the foreground refreshes immediately and keeps one set of listeners',async()=>{
  const h=harness(),events=browserEvents(h),calls=[];humanDuel(h);h.S.duel.mode='match';
  h.applyState({...copy(h.S.duel),transport:{version:1,kind:'full',state_token:'a'.repeat(64)}});
  h.context.fetch=async(path,init)=>{calls.push(path);return response(copy(h.S.duel));};
  try {
    h.startDuelPoll();await timer(h,0);assert.match(calls[0],/wait=25/);
    const visibilityListeners=events.listeners.get('visibilitychange').size;
    events.emit('online');assert.equal(h.S.duelConnection,'reconnecting');
    await timer(h,0);assert.equal(calls[1],'/api/duels/room-A?compact=1&delta=1');
    assert.equal(h.S.duelConnection,'connected');
    h.context.document.visibilityState='hidden';events.emit('visibilitychange');
    assert.ok(![...h.timers.values()].some(value=>value.delay===0));
    h.context.document.visibilityState='visible';events.emit('visibilitychange');await timer(h,0);
    assert.equal(calls[2],'/api/duels/room-A?compact=1&delta=1');
    for(const type of ['online','offline'])assert.equal(events.listeners.get(type).size,1);
    assert.equal(events.listeners.get('visibilitychange').size,visibilityListeners);
  }finally{h.stopDuelPoll();}
  for(const type of ['online','offline','visibilitychange'])assert.equal(events.listeners.get(type).size,0);
});

test('offline input is held without failed fetch loops and the next online snapshot restores controls',async()=>{
  const h=harness(),events=browserEvents(h),calls=[];humanDuel(h);
  h.context.navigator.onLine=false;
  h.context.fetch=async(path,init)=>{calls.push(init.method);return response({...copy(h.S.duel),revision:2});};
  try {
    h.startDuelPoll();await timer(h,0);
    assert.equal(h.S.duelConnection,'offline');assert.equal(h.node('#duel-connection-status').hidden,false);
    await h.submitActions(['summon']);await timer(h,2000);assert.deepEqual(calls,[]);
    h.context.navigator.onLine=true;events.emit('online');await timer(h,0);
    assert.equal(h.S.duelConnection,'connected');assert.equal(h.S.duel.revision,2);
    assert.equal(h.node('#duel-connection-status').hidden,true);assert.deepEqual(calls,['GET']);
  }finally{h.stopDuelPoll();}
});

test('repeated connection failures back off and notify once before a successful refresh',async()=>{
  const h=harness();humanDuel(h);let calls=0;
  h.context.fetch=async()=>{if(++calls<=2)throw new TypeError('network unavailable');return response(copy(h.S.duel));};
  try {
    h.startDuelPoll();await timer(h,0);await timer(h,2000);
    assert.equal(h.messages.length,1);assert.equal(h.S.duelConnection,'reconnecting');
    await timer(h,4000);assert.equal(h.S.duelConnection,'connected');
    assert.equal(h.node('#duel-connection-status').hidden,true);
  }finally{h.stopDuelPoll();}
});

test('a recovered connection resumes native automatic chain timing without waiting for another long poll',async()=>{
  const h=harness(),calls=[];
  humanDuel(h,{id:'chain',kind:16,special_count:0,actions:[{id:'pass',kind:'pass'}]});
  h.S.duelConnection='reconnecting';h.S.chainTiming='smart';
  h.context.fetch=async(path,init)=>{
    calls.push(init.method);
    return response(init.method==='GET'?copy(h.S.duel):{...copy(h.S.duel),revision:2,prompt:null});
  };
  try {
    h.startDuelPoll({refresh:true});await timer(h,0);await settleDuelUI();
    assert.deepEqual(calls,['GET','POST']);assert.equal(h.S.duel.prompt,null);
  }finally{h.stopDuelPoll();}
});

test('an HTML gateway error keeps its HTTP status and a malformed successful response remains an error',async()=>{
  const h=harness();
  h.context.fetch=async()=>proxyFailure();
  await assert.rejects(h.api('/api/duels/room-A'),error=>error.status===503 && /503/.test(error.message));
  h.context.fetch=async()=>({ok:true,status:200,json:async()=>{throw new SyntaxError('truncated');}});
  await assert.rejects(h.api('/api/duels/room-A'),error=>error.name==='ProtocolError');
});

test('an unavailable room releases its real presentation lease and stops retries without inventing a game result',async()=>{
  const h=harness(),events=browserEvents(h),leaseCalls=[];humanDuel(h);const before=copy(h.S.duel);
  const sync=duelSyncModule.mountDuelPresentationSync({duelId:before.id,isBusy:()=>true,
    setTimeout:h.context.setTimeout,clearTimeout:h.context.clearTimeout,
    api:async(path,method)=>{leaseCalls.push(method);return {completed_revision:-1};}});
  await sync.ready;h.override('duelPresentationSync',sync);h.override('duelPresentationSyncRoomId',before.id);
  h.context.fetch=async()=>({ok:false,status:404,json:async()=>({error:'room unavailable'})});
  h.startDuelPoll();await timer(h,0);await settleDuelUI();
  assert.equal(h.S.duelConnection,'unavailable');assert.deepEqual(copy(h.S.duel),before);
  assert.match(h.node('#duel-connection-status').innerHTML,/返回大厅/);
  assert.equal(h.timers.size,0);
  assert.deepEqual(leaseCalls,['POST','DELETE']);
  for(const type of ['online','offline','visibilitychange'])assert.equal(events.listeners.get(type).size,0);
});

test('a partial high revision cannot poison the current duel or confirm an uncertain action',()=>{
  const h=harness();humanDuel(h);const before=copy(h.S.duel);h.S.duelActionUncertain=true;
  for(const value of [null,{id:before.id,revision:99},{...before,revision:99,players:[]},{...before,revision:99,log:null},
    {...before,revision:99,prompt:{...before.prompt,actions:[null]}}])
    assert.throws(()=>h.applyState(value,{confirmAction:true}),error=>error.name==='ProtocolError');
  assert.deepEqual(copy(h.S.duel),before);assert.equal(h.S.duelActionUncertain,true);
  h.applyState(before);assert.equal(h.S.duelActionUncertain,true,'an unrelated old response does not confirm the submission');
  h.applyState(before,{confirmAction:true});assert.equal(h.S.duelActionUncertain,false);
});

test('a failed room load resumes the existing duel subscription instead of leaving its scene frozen',async()=>{
  const h=harness();humanDuel(h);const before=copy(h.S.duel);
  h.context.fetch=async()=>{throw new TypeError('room load failed');};
  try {
    await assert.rejects(h.openDuel('another-room'),/room load failed/);
    assert.deepEqual(copy(h.S.duel),before);assert.equal(h.S.duelConnection,'reconnecting');
    assert.ok([...h.timers.values()].some(value=>value.delay===0));
    h.context.fetch=async()=>response(copy(before));await timer(h,0);
    assert.equal(h.S.duelConnection,'connected');
  }finally{h.stopDuelPoll();}
});

test('a lost POST and failed verification block another move until a fresh GET, without replaying the first move',async()=>{
  const h=harness(),calls=[];humanDuel(h);let available=false;
  h.context.fetch=async(path,init)=>{
    calls.push(init.method);
    if(init.method==='POST')return proxyFailure();
    if(!available)throw new TypeError('offline');
    return response(copy(h.S.duel));
  };
  try {
    await assert.rejects(h.submitActions(['summon']),error=>error.status===503);
    assert.equal(h.S.actionSubmitting,false);assert.equal(h.S.duelActionUncertain,true);
    await h.submitActions(['summon']);assert.deepEqual(calls,['POST','GET']);
    assert.match(h.node('#duel-connection-status').innerHTML,/尚未确认/);
    available=true;await timer(h,0);
    assert.equal(h.S.duelActionUncertain,false);assert.equal(h.S.duelConnection,'connected');
    assert.deepEqual(calls,['POST','GET','GET']);
  }finally{h.stopDuelPoll();}
});

test('a poll issued before a failed POST cannot unlock input while its verification is pending or failed',async()=>{
  const h=harness(),old=deferred(),check=deferred();humanDuel(h);let reads=0;
  h.context.fetch=async(path,init)=>init.method==='POST'?proxyFailure():++reads===1?old.promise:check.promise;
  try {
    h.startDuelPoll();const previous=timer(h,0);await settleDuelUI();
    const submission=assert.rejects(h.submitActions(['summon']),error=>error.status===503);await settleDuelUI();
    old.resolve(response(copy(h.S.duel)));await previous;
    assert.equal(h.S.duelActionUncertain,true);assert.equal(h.S.duelConnection,'reconnecting');
    check.reject(new TypeError('verification lost'));await submission;
    assert.equal(h.S.actionSubmitting,false);assert.equal(h.S.duelActionUncertain,true);
  }finally{h.stopDuelPoll();}
});

test('an incomplete successful POST still requires verification and cannot release input after a failed GET',async()=>{
  const h=harness(),calls=[];humanDuel(h);const before=copy(h.S.duel);
  h.context.fetch=async(path,init)=>{
    calls.push(init.method);
    if(init.method==='POST')return response({id:before.id,revision:99});
    throw new TypeError('verification unavailable');
  };
  try {
    await assert.rejects(h.submitActions(['summon']),error=>error.name==='ProtocolError');
    assert.deepEqual(copy(h.S.duel),before);assert.equal(h.S.duelActionUncertain,true);
    await h.submitActions(['summon']);assert.deepEqual(calls,['POST','GET']);
  }finally{h.stopDuelPoll();}
});

test('a surrender transport deadline keeps the subscription alive and a confirmed result completes return-home',async()=>{
  const h=harness(),calls=[];humanDuel(h);
  const before=copy(h.S.duel),finished={...before,revision:2,status:'finished',prompt:null};
  let postSignal;
  h.override('refreshPlayerData',async()=>{});h.override('captureRenderedPage',()=>{});
  h.context.fetch=async(path,init)=>{
    calls.push(init.method);
    if(init.method==='GET')return response(calls.length===1?before:finished);
    postSignal=init.signal;
    return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(Object.assign(new Error('expired'),{name:'AbortError'})),{once:true}));
  };
  try {
    h.startDuelPoll();await timer(h,0);const epoch=h.S.duelEpoch;
    h.navigate('home');const work=h.node('[data-confirm]').click();await settleDuelUI();
    assert.equal(h.S.duelEpoch,epoch);assert.equal(h.S.duel.status,'playing');
    assert.ok([...h.timers.values()].some(value=>value.delay===1000),'surrender does not stop the live subscription');
    timer(h,30000);await work;
    assert.equal(postSignal.aborted,true);assert.equal(h.S.duel.status,'finished');assert.equal(h.S.route,'home');
    assert.deepEqual(calls,['GET','POST','GET']);
  }finally{h.stopDuelPoll();}
});

test('an unconfirmed surrender preserves a playing field and asks for retry without resending POST',async()=>{
  const h=harness(),calls=[];humanDuel(h);const before=copy(h.S.duel);
  h.context.fetch=async(path,init)=>{
    calls.push(init.method);return init.method==='POST'?proxyFailure():response(copy(before));
  };
  try {
    await assert.rejects(h.context.surrender(),error=>error.status===503 && /确认当前状态后重试/.test(error.message));
    assert.deepEqual(copy(h.S.duel),before);assert.equal(h.S.route,'duel');
    assert.equal(h.S.duelConnection,'connected');assert.equal(h.S.duelActionUncertain,false);
    await timer(h,0);assert.deepEqual(calls,['POST','GET','GET']);
  }finally{h.stopDuelPoll();}
});

test('failed surrender verification keeps the field and refresh loop until a complete snapshot arrives',async()=>{
  const h=harness(),calls=[];humanDuel(h);const before=copy(h.S.duel);let available=false;
  h.context.fetch=async(path,init)=>{
    calls.push(init.method);
    if(init.method==='POST')return response({id:before.id,revision:99});
    if(!available)throw new TypeError('verification unavailable');
    return response(copy(before));
  };
  try {
    await assert.rejects(h.context.surrender(),error=>error.name==='ProtocolError' && /重试/.test(error.message));
    assert.deepEqual(copy(h.S.duel),before);assert.equal(h.S.duelActionUncertain,true);
    assert.equal(h.S.duelConnection,'reconnecting');assert.equal(h.S.route,'duel');
    available=true;await timer(h,0);
    assert.equal(h.S.duelActionUncertain,false);assert.equal(h.S.duelConnection,'connected');
    assert.deepEqual(calls,['POST','GET','GET']);
  }finally{h.stopDuelPoll();}
});

test('a subscription-confirmed terminal result cancels pending surrender and permits exit immediately',async()=>{
  const h=harness(),calls=[];humanDuel(h);let postSignal;
  h.override('refreshPlayerData',async()=>{});h.override('captureRenderedPage',()=>{});
  h.override('applyClientResourceSettings',()=>{});
  const clock=h.context.ensureDuelPresentationClock();clock.setPaused(true);
  h.context.fetch=async(path,init)=>{
    calls.push(init.method);postSignal=init.signal;
    return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(Object.assign(new Error('finished'),{name:'AbortError'})),{once:true}));
  };
  try {
    const work=h.context.surrender();await settleDuelUI();
    h.applyState({...copy(h.S.duel),revision:2,status:'finished',prompt:null});
    const epoch=h.S.duelEpoch,terminalTimer=h.context.setTimeout(()=>{},50);
    timer(h,50);await work;
    assert.equal(postSignal.aborted,true);assert.deepEqual(calls,['POST']);
    assert.equal(clock.paused,false);assert.equal(h.S.duelEpoch,epoch);
    assert.ok(h.timers.has(terminalTimer),'an already-confirmed terminal presentation is not stopped');
    await h.context.surrender();h.navigate('home');assert.equal(h.S.route,'home');assert.deepEqual(calls,['POST']);
  }finally{h.stopDuelPoll();h.context.disposeDuelPresentationClock();}
});

test('surrender requests cancel across account, login, duel and route changes without touching replacements',async()=>{
  for(const change of ['account','login','duel','room','route']) {
    const h=harness(),calls=[];humanDuel(h);let signal;
    h.context.fetch=async(path,init)=>{
      calls.push(init.method);signal=init.signal;
      return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(Object.assign(new Error('departed'),{name:'AbortError'})),{once:true}));
    };
    try {
      const work=assert.rejects(h.context.surrender(),{name:'AbortError'});await settleDuelUI();
      if(change==='account')h.S.user={id:'B',username:'B'};
      if(change==='login')h.S.accountEpoch++;
      if(change==='duel')h.S.duelEpoch++;
      if(change==='route')h.S.route='home';
      const replacement={...copy(h.S.duel),...(change==='room'?{id:'replacement'}:{})};h.S.duel=replacement;
      timer(h,50);await work;
      assert.equal(signal.aborted,true);assert.equal(h.S.duel,replacement);assert.equal(h.S.duel.status,'playing');
      assert.deepEqual(calls,['POST']);assert.equal(h.S.duelActionUncertain,false);
      assert.ok(![...h.timers.values()].some(value=>value.delay===30000));
    }finally{h.stopDuelPoll();}
  }
});

test('surrender verification has its own deadline and leaves recovery running after a lost GET',async()=>{
  const h=harness(),calls=[];humanDuel(h);const before=copy(h.S.duel);let getSignal;
  h.context.fetch=async(path,init)=>{
    calls.push(init.method);
    if(init.method==='POST')return proxyFailure();
    getSignal=init.signal;
    return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(Object.assign(new Error('expired'),{name:'AbortError'})),{once:true}));
  };
  try {
    const work=assert.rejects(h.context.surrender(),error=>error.status===503 && /重试/.test(error.message));
    await settleDuelUI();timer(h,10000);await work;
    assert.equal(getSignal.aborted,true);assert.deepEqual(copy(h.S.duel),before);
    assert.equal(h.S.duelConnection,'reconnecting');assert.equal(h.S.duelActionUncertain,true);
    assert.deepEqual(calls,['POST','GET']);assert.ok([...h.timers.values()].some(value=>value.delay===0));
  }finally{h.stopDuelPoll();}
});

test('an AI context transport deadline releases the decision lock and offers retry',async()=>{
  const h=harness(),calls=[];
  h.context.fetch=async(path,init)=>{
    calls.push(path);
    return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(Object.assign(new Error('expired'),{name:'AbortError'})),{once:true}));
  };
  const work=h.driveAI();await settleDuelUI();assert.equal(h.S.aiBusy,true);
  timer(h,10000);await work;
  assert.equal(h.S.aiBusy,false);assert.match(h.S.aiError,/超时/);
  assert.deepEqual(calls,['/api/duels/room-A/ai-context']);
});

test('a lost browser AI response is reconciled without repeating the model decision or native action',async()=>{
  const h=harness(),calls=[];let decisions=0;
  h.storage.set('ygo.A.ai.default',JSON.stringify(localConfig()));
  h.override('requestDecision',async()=>{decisions++;return {action_ids:['legal'],reason:'test decision'};});
  const next={...copy(h.S.duel),revision:2,prompt:{...copy(h.S.duel.prompt),id:'next'}};
  h.context.fetch=async(path,init)=>{
    calls.push({path,method:init.method});
    return path.endsWith('/ai-context')?response(copy(h.S.duel)):init.method==='POST'?proxyFailure():response(next);
  };
  try {
    await h.driveAI();assert.equal(decisions,1);assert.equal(h.S.aiBusy,false);assert.equal(h.S.aiError,null);
    assert.equal(h.S.duel.prompt.id,'next');assert.equal(h.S.duelActionUncertain,false);
    assert.deepEqual(calls.map(value=>value.method),['GET','POST','GET']);
  }finally{h.stopDuelPoll();}
});

test('GPU recovery remounts the current snapshot even if disposal fails, without opening another duel',async()=>{
  const h=harness(),options=[],scenes=[];humanDuel(h);const before=copy(h.S.duel);
  h.override('updateDuelDOM',()=>{});
  h.override('mountDuelCutins',()=>({dispose(){}}));h.override('bindNativeDuelControls',()=>({dispose(){}}));
  h.context.__loadScene=async()=>({mountDuelScene(host,value){
    options.push(value);const scene={ready:Promise.resolve(),update(){},dispose(){if(scenes.length===1)throw new Error('GPU disposal failed');}};
    scenes.push(scene);return scene;
  }});
  await h.mountScene();options[0].onContextChange({lost:true});
  assert.equal(h.S.duelSceneContextLost,true);assert.match(h.node('#duel-connection-status').innerHTML,/重载场地/);
  await h.node('[data-reload-duel-scene]').click();
  assert.equal(scenes.length,2);assert.deepEqual(copy(h.S.duel),before);assert.equal(options[1].openingDraw,false);
  assert.equal(h.S.duelSceneContextLost,false);
  options[0].onContextChange({lost:true});assert.equal(h.S.duelSceneContextLost,false,'old GPU callbacks are ignored');
});

test('a failure after scene construction releases resources and leaves a working initial-draw retry',async()=>{
  const h=harness();humanDuel(h);let disposed=0,mounted=0;
  h.S.openingDuel=true;
  h.override('updateDuelDOM',()=>{});h.override('mountDuelCutins',()=>({dispose(){}}));h.override('bindNativeDuelControls',()=>({dispose(){}}));
  h.context.__loadScene=async()=>({mountDuelScene(host,options){
    const first=++mounted===1;
    assert.equal(options.openingDraw,true);
    return {ready:Promise.resolve(),update(){if(first)throw new Error('first snapshot failed');},dispose(){disposed++;}};
  }});
  await h.mountScene();assert.equal(disposed,1);assert.equal(h.S.duelSceneLoading,false);assert.equal(h.S.openingDuel,true);
  assert.match(h.node('#duel-scene').innerHTML,/data-retry-duel-scene/);
  await h.node('[data-retry-duel-scene]').click();assert.equal(mounted,2);assert.equal(h.S.duelSceneLoading,false);
});
