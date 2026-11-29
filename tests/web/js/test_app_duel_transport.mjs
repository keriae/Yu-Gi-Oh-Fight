import test from 'node:test';
import {assert,copy,deferred,harness,humanDuel,settleDuelUI} from './helpers/client-harness.mjs';

const token='a'.repeat(64),otherToken='b'.repeat(64);
const response=value=>({ok:true,status:200,json:async()=>value});
const proxyFailure=()=>({ok:false,status:503,json:async()=>({error:'reply lost'})});
const full=(state,stateToken=token)=>({...copy(state),transport:{version:1,kind:'full',state_token:stateToken}});
const clock=(version=2,sampled_at=1000)=>({enabled:true,limit_seconds:180,version,sampled_at,
  active_player:'A',turn:1,remaining_ms:{A:175000,'ai-A':180000},pause_reason:null});
const unchanged=(state,overrides={})=>({id:state.id,revision:state.revision,clock:clock(3,2000),
  transport:{version:1,kind:'unchanged',base_revision:state.revision,state_token:token},...overrides});
function timer(h,delay) {
  const entry=[...h.timers.entries()].find(([,value])=>value.delay===delay);
  assert.ok(entry,`missing ${delay}ms timer`);h.timers.delete(entry[0]);return entry[1].fn();
}
function fixture({seed=false}={}) {
  const h=harness();humanDuel(h,{actions:[{id:'summon',kind:'summon'}]});
  h.S.duel={...h.S.duel,mode:'match',clock:clock(),board:{viewer_side:0},
    log:['a turn'],events:[{kind:'move',card:{code:123}}],
    players:h.S.duel.players.map((player,index)=>({...player,zones:{hand:[{code:123+index}],grave:[]}}))};
  h.override('driveAI',async()=>{});if(seed)h.applyState(full(h.S.duel));return h;
}

test('the first GET establishes a compact cursor and clock-only subscriptions retain the field and interaction state',async()=>{
  const h=fixture(),original=copy(h.S.duel),calls=[];let renders=0;
  h.override('render',()=>renders++);h.S.choices=['summon'];h.S.actionOpen=true;h.S.fieldView=true;
  const focus=h.node('#action-panel');focus.focus();const queue=[{kind:'move'}];h.setScene({queue,pendingPresentationDuration:700});
  h.context.fetch=async(path,init)=>{calls.push({path,init});return response(calls.length===1?full(original):unchanged(original));};
  try {
    h.startDuelPoll();await timer(h,0);assert.equal(calls[0].path,'/api/duels/room-A?compact=1&delta=1');
    await timer(h,1000);assert.equal(calls[1].path,`/api/duels/room-A?since=1&wait=25&since_clock_version=2&compact=1&delta=1&state_token=${token}`);
    assert.deepEqual(copy(h.S.duel),{...original,clock:clock(3,2000)});
    assert.equal(Object.hasOwn(h.S.duel,'transport'),false);assert.equal(renders,0);
    assert.deepEqual(copy(h.S.choices),['summon']);assert.equal(h.S.actionOpen,true);assert.equal(h.S.fieldView,true);
    assert.equal(h.context.document.activeElement,focus);assert.deepEqual(queue,[{kind:'move'}]);
    assert.ok(calls.every(call=>call.init.cache==='no-store'));
  }finally{h.stopDuelPoll();}
});

test('untimed practice without AI keeps a long-poll subscription after its first complete state',async()=>{
  const h=fixture(),calls=[];
  h.S.duel.mode='practice';delete h.S.duel.clock;delete h.S.duel.ai_status;
  const original=copy(h.S.duel);h.applyState(full(original));
  h.context.fetch=async path=>{calls.push(path);return response(unchanged(original,{clock:null}));};
  try {
    h.startDuelPoll();await timer(h,0);await timer(h,1000);
    assert.equal(calls.length,2);
    assert.ok(calls.every(path=>path===`/api/duels/room-A?since=1&wait=25&compact=1&delta=1&state_token=${token}`));
    assert.deepEqual(copy(h.S.duel.players),original.players);assert.equal(h.S.duelConnection,'connected');
  }finally{h.stopDuelPoll();}
});

test('a changed revision delta reaches the existing renderer as a complete state and advances its cursor',async()=>{
  const h=fixture({seed:true}),before=copy(h.S.duel),calls=[],painted=[];
  h.S.choices=['summon'];h.override('render',()=>painted.push(copy(h.S.duel)));
  const payload={id:before.id,revision:2,clock:clock(3,2000),changes:[
    ['set',['players',0,'zones','hand',0,'code'],456],['append',['log'],['summoned']],
    ['set',['events'],[{kind:'summon',card:{code:456}}]],['set',['prompt','id'],'next'],
  ],transport:{version:1,kind:'delta',base_revision:1,base_token:token,state_token:otherToken}};
  h.context.fetch=async path=>{calls.push(path);return response(calls.length===1?payload:
    {...unchanged(h.S.duel),transport:{version:1,kind:'unchanged',base_revision:2,state_token:otherToken}});};
  try {
    h.startDuelPoll();await timer(h,0);
    assert.equal(h.S.duel.revision,2);assert.equal(h.S.duel.players[0].zones.hand[0].code,456);
    assert.deepEqual(copy(h.S.duel.log),['a turn','summoned']);assert.deepEqual(copy(h.S.choices),[]);
    assert.equal(painted.length,1);assert.equal(Object.hasOwn(painted[0],'transport'),false);
    assert.deepEqual(painted[0].players[1],before.players[1]);assert.equal(painted[0].prompt.id,'next');
    await timer(h,1000);assert.match(calls[1],new RegExp(`since=2&wait=25&since_clock_version=3&compact=1&delta=1&state_token=${otherToken}$`));
    assert.equal(painted.length,1,'clock heartbeat does not repaint the field');
  }finally{h.stopDuelPoll();}
});

test('a malformed delta immediately recovers a full view without applying a partial board',async()=>{
  const h=fixture({seed:true}),before=copy(h.S.duel),calls=[];
  const bad={id:before.id,revision:2,clock:clock(),changes:[
    ['set',['players',0,'zones','hand',0,'code'],999],['set',['players',4,'lp'],0],
  ],transport:{version:1,kind:'delta',base_revision:1,base_token:token,state_token:otherToken}};
  h.context.fetch=async path=>{calls.push(path);return response(calls.length===1?bad:full({...before,revision:2},otherToken));};
  try {
    h.startDuelPoll();await timer(h,0);
    assert.equal(calls.length,2);assert.equal(calls[1],'/api/duels/room-A?compact=1&delta=1');
    assert.equal(h.S.duel.players[0].zones.hand[0].code,123);assert.equal(h.S.duel.revision,2);
    assert.equal(h.S.duelConnection,'connected');assert.equal(h.messages.length,0);
  }finally{h.stopDuelPoll();}
});

test('a stale clock-only reply cannot undo a newer presentation acknowledgement or lose the cursor',async()=>{
  const h=fixture({seed:true}),calls=[],original=copy(h.S.duel),ack=clock(9,9000);let renders=0;
  h.S.duel={...h.S.duel,clock:ack};h.override('render',()=>renders++);
  h.context.fetch=async path=>{calls.push(path);return response(unchanged(original,{clock:clock(3,3000)}));};
  try {
    h.startDuelPoll();await timer(h,0);assert.deepEqual(copy(h.S.duel.clock),ack);assert.equal(renders,0);
    await timer(h,1000);assert.equal(calls.length,2);assert.ok(calls.every(path=>path.includes(`since_clock_version=9&compact=1&delta=1&state_token=${token}`)));
    assert.deepEqual(copy(h.S.duel.players),original.players);
  }finally{h.stopDuelPoll();}
});

test('wrong token, base revision, room and unknown protocol immediately fetch a full state without retry backoff',async()=>{
  for(const edit of [payload=>payload.transport.state_token=otherToken,payload=>payload.transport.base_revision=0,
    payload=>payload.id='wrong-room',payload=>payload.transport.version=2,payload=>payload.transport.kind='unknown']) {
    const h=fixture({seed:true}),before=copy(h.S.duel),bad=unchanged(before),calls=[];edit(bad);
    const next={...before,revision:2,prompt:{...before.prompt,id:'next'}};
    h.context.fetch=async path=>{calls.push(path);return response(calls.length===1?bad:full(next,otherToken));};
    try {
      h.startDuelPoll();await timer(h,0);assert.equal(calls.length,2);
      assert.equal(calls[1],'/api/duels/room-A?compact=1&delta=1');assert.equal(h.S.duel.revision,2);
      assert.equal(h.S.duelConnection,'connected');assert.equal(h.messages.length,0);
      assert.ok(![...h.timers.values()].some(value=>value.delay===2000));
      await timer(h,1000);assert.match(calls[2],new RegExp(`state_token=${otherToken}$`));
    }finally{h.stopDuelPoll();}
  }
});

test('an unknown initial full envelope performs one immediate full resync',async()=>{
  const h=fixture(),before=copy(h.S.duel),calls=[];
  h.context.fetch=async path=>{calls.push(path);const payload=full(before);if(calls.length===1)payload.transport.version=2;return response(payload);};
  try {
    h.startDuelPoll();await timer(h,0);assert.deepEqual(calls,['/api/duels/room-A?compact=1&delta=1','/api/duels/room-A?compact=1&delta=1']);
    assert.equal(h.S.duelConnection,'connected');assert.ok(![...h.timers.values()].some(value=>value.delay===2000));
  }finally{h.stopDuelPoll();}
});

test('a same-revision full update replaces viewer fields and uses its new token on the following subscription',async()=>{
  const h=fixture({seed:true}),before=copy(h.S.duel),next=copy(before),calls=[];next.players[0].appearance={avatar:'new'};
  h.context.fetch=async path=>{calls.push(path);return response(full(next,otherToken));};
  try {
    h.startDuelPoll();await timer(h,0);assert.deepEqual(copy(h.S.duel.players[0].appearance),{avatar:'new'});
    await timer(h,1000);assert.match(calls[1],new RegExp(`state_token=${otherToken}$`));
  }finally{h.stopDuelPoll();}
});

test('a successful POST retires its old token and the next poll acquires a fresh full baseline',async()=>{
  const h=fixture({seed:true}),before=copy(h.S.duel),calls=[],next={...before,revision:2,prompt:{...before.prompt,id:'next'}};
  h.context.fetch=async(path,init)=>{calls.push({path,method:init.method});return response(init.method==='POST'?next:full(next,otherToken));};
  try {
    await h.submitActions(['summon']);assert.equal(h.S.duel.revision,2);
    h.startDuelPoll();await timer(h,0);assert.equal(calls[1].path,'/api/duels/room-A?compact=1&delta=1');
    await timer(h,1000);assert.match(calls[2].path,new RegExp(`state_token=${otherToken}$`));
    assert.equal(calls.filter(call=>call.method==='POST').length,1);
  }finally{h.stopDuelPoll();}
});

test('lost POST recovery and its refresh subscription share one pending GET without resending the move',async()=>{
  const h=fixture(),pending=deferred(),calls=[],before=copy(h.S.duel);
  h.context.fetch=async(path,init)=>{calls.push({path,method:init.method,signal:init.signal});return init.method==='POST'?proxyFailure():pending.promise;};
  try {
    const submission=assert.rejects(h.submitActions(['summon']),error=>error.status===503);await settleDuelUI();
    const poll=timer(h,0);await settleDuelUI();assert.deepEqual(calls.map(call=>call.method),['POST','GET']);
    pending.resolve(response(full({...before,revision:2})));await submission;await poll;
    assert.equal(h.S.duel.revision,2);assert.equal(h.S.duelConnection,'connected');assert.equal(h.S.duelActionUncertain,false);
    assert.equal([...h.timers.values()].filter(value=>value.delay===1000).length,1);
  }finally{h.stopDuelPoll();}
});

test('an unknown envelope shared by action recovery and refresh causes only one full resync GET',async()=>{
  const h=fixture(),pending=deferred(),calls=[],before=copy(h.S.duel),bad=full(before);bad.transport.version=2;
  h.context.fetch=async(path,init)=>{
    calls.push({path,method:init.method});
    if(init.method==='POST')return proxyFailure();
    return calls.length===2?pending.promise:response(full({...before,revision:2}));
  };
  try {
    const submission=assert.rejects(h.submitActions(['summon']),error=>error.name==='DuelTransportMismatch');await settleDuelUI();
    const poll=timer(h,0);await settleDuelUI();assert.equal(calls.length,2);
    pending.resolve(response(bad));await submission;await poll;
    assert.deepEqual(calls.map(call=>call.method),['POST','GET','GET']);
    assert.ok(calls.filter(call=>call.method==='GET').every(call=>call.path==='/api/duels/room-A?compact=1&delta=1'));
    assert.equal(h.S.duel.revision,2);assert.equal(h.S.duelActionUncertain,false);assert.equal(h.S.duelConnection,'connected');
    assert.ok(![...h.timers.values()].some(value=>value.delay===2000));
  }finally{h.stopDuelPoll();}
});

test('the action recovery deadline leaves its shared poll alive to confirm the eventual response',async()=>{
  const h=fixture(),pending=deferred(),calls=[],before=copy(h.S.duel);
  h.context.fetch=async(path,init)=>{calls.push({method:init.method,signal:init.signal});return init.method==='POST'?proxyFailure():pending.promise;};
  try {
    const submission=assert.rejects(h.submitActions(['summon']),error=>error.status===503);await settleDuelUI();
    const poll=timer(h,0);await settleDuelUI();assert.equal(calls.length,2);timer(h,10000);await submission;
    assert.equal(calls[1].signal.aborted,false);assert.equal(h.S.duelActionUncertain,true);
    assert.ok(![...h.timers.values()].some(value=>value.delay===0),'the live shared poll must not restart after the shorter deadline');
    pending.resolve(response(full({...before,revision:2})));await poll;
    assert.equal(h.S.duelActionUncertain,false);assert.equal(h.S.duelConnection,'connected');assert.equal(h.S.duel.revision,2);
    assert.deepEqual(calls.map(call=>call.method),['POST','GET']);
  }finally{h.stopDuelPoll();}
});

test('restarting only the refresh consumer retains an active action consumer and one eventual poll timer',async()=>{
  const h=fixture(),pending=deferred(),calls=[],before=copy(h.S.duel);
  h.context.fetch=async(path,init)=>{calls.push({method:init.method,signal:init.signal});return init.method==='POST'?proxyFailure():pending.promise;};
  try {
    const submission=assert.rejects(h.submitActions(['summon']),error=>error.status===503);await settleDuelUI();
    const oldPoll=timer(h,0);await settleDuelUI();h.startDuelPoll({refresh:true});await oldPoll;
    assert.equal(calls[1].signal.aborted,false);const newPoll=timer(h,0);await settleDuelUI();assert.equal(calls.length,2);
    pending.resolve(response(full({...before,revision:2})));await submission;await newPoll;
    assert.equal(h.S.duel.revision,2);assert.equal([...h.timers.values()].filter(value=>value.delay===1000).length,1);
  }finally{h.stopDuelPoll();}
});

test('a pending immediate GET from before the failed POST cannot be reused to clear uncertainty',async()=>{
  const h=fixture(),old=deferred(),check=deferred(),calls=[],before=copy(h.S.duel);let reads=0;
  h.context.fetch=async(path,init)=>{calls.push({path,method:init.method,signal:init.signal});
    return init.method==='POST'?proxyFailure():++reads===1?old.promise:check.promise;};
  try {
    h.startDuelPoll();const oldPoll=timer(h,0);await settleDuelUI();
    const submission=assert.rejects(h.submitActions(['summon']),error=>error.status===503);await settleDuelUI();
    const newPoll=timer(h,0);await settleDuelUI();assert.deepEqual(calls.map(call=>call.method),['GET','POST','GET']);
    assert.ok(calls.filter(call=>call.method==='GET').every(call=>call.path==='/api/duels/room-A?compact=1&delta=1'));
    old.resolve(response(full({...before,revision:99})));await oldPoll;assert.equal(h.S.duel.revision,1);assert.equal(h.S.duelActionUncertain,true);
    check.resolve(response(full({...before,revision:2})));await submission;await newPoll;
    assert.equal(h.S.duel.revision,2);assert.equal(h.S.duelActionUncertain,false);
  }finally{h.stopDuelPoll();}
});

test('leaving the room or relogging the same account aborts all shared consumers and ignores their later completion',async()=>{
  for(const leave of [h=>{h.stopDuelPoll();h.S.route='home';},h=>h.switchAccount('A',copy(h.S.duel))]) {
    const h=fixture(),pending=deferred(),calls=[],before=copy(h.S.duel);
    h.context.fetch=async(path,init)=>{calls.push({method:init.method,signal:init.signal});return init.method==='POST'?proxyFailure():pending.promise;};
    try {
      const submission=h.submitActions(['summon']);await settleDuelUI();const poll=timer(h,0);await settleDuelUI();
      leave(h);await submission;await poll;assert.equal(calls[1].signal.aborted,true);
      pending.resolve(response(full({...before,revision:99})));await settleDuelUI();
      assert.equal(h.S.duel.revision,1);assert.equal(h.S.actionSubmitting,false);
      assert.ok(![...h.timers.values()].some(value=>value.delay===1000));
    }finally{h.stopDuelPoll();}
  }
});
