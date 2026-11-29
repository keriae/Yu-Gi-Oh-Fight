import test from 'node:test';
import assert from 'node:assert/strict';
import {createDuelRecoveryReads,createDuelStateTransport,duelTransportScope} from '../../../clients/web/duel-transport.js';

const copy=value=>JSON.parse(JSON.stringify(value));
const token='a'.repeat(64),otherToken='b'.repeat(64);
const scope={accountEpoch:1,duelEpoch:2,userId:'A',duelId:'room-A',viewerSide:0,spectator:false};
const state=()=>({id:'room-A',revision:8,status:'playing',players:[{id:'A',zones:{hand:[{code:123}]}},{id:'B'}],
  log:['turn'],events:[{kind:'move',card:{code:123}}],board:{viewer_side:0},
  prompt:{id:'p1',player:'A',actions:[{id:'summon'}]},clock:{version:2,sampled_at:10}});
const full=(value=state(),stateToken=token)=>({...value,transport:{version:1,kind:'full',state_token:stateToken}});
const unchanged=(clock={version:3,sampled_at:20})=>({id:'room-A',revision:8,clock,
  transport:{version:1,kind:'unchanged',base_revision:8,state_token:token}});
const delta=(changes=[],revision=9)=>({id:'room-A',revision,clock:{version:3,sampled_at:20},changes,
  transport:{version:1,kind:'delta',base_revision:8,base_token:token,state_token:otherToken}});
function baseline(transport=createDuelStateTransport()) {
  const current=transport.hydrate(full(),scope,null,{fromGet:true});transport.accept(current,scope);
  return {transport,current};
}
const mismatch=error=>error.name==='DuelTransportMismatch';

test('a compact clock update restores the complete private viewer state without transport metadata',()=>{
  const {transport,current}=baseline(),next=transport.hydrate(unchanged(),scope,current,{fromGet:true});
  assert.deepEqual(next,{...state(),clock:{version:3,sampled_at:20}});
  assert.equal(Object.hasOwn(next,'transport'),false);assert.equal(transport.cursor(scope,next),token);
  transport.accept(next,scope);assert.equal(transport.mode(scope),'compact');
});

test('stored full state survives mutation of the original response and previously hydrated copies',()=>{
  const transport=createDuelStateTransport(),payload=full(),current=transport.hydrate(payload,scope,null);
  transport.accept(current,scope);payload.players[0].zones.hand[0].code=999;current.log.push('mutated');
  const first=transport.hydrate(unchanged(),scope,current);first.events[0].card.code=777;
  first.players[0].zones.hand.length=0;transport.accept(first,scope);
  assert.deepEqual(transport.hydrate(unchanged(),scope,first),{...state(),clock:{version:3,sampled_at:20}});
});

test('clock-only payloads require an exact baseline, revision, room and protocol',()=>{
  const edits=[value=>value.transport.state_token=otherToken,value=>value.transport.base_revision=7,
    value=>value.revision=9,value=>value.id='room-B',value=>value.transport.version=2,
    value=>value.transport.kind='patch',value=>value.transport.state_token='bad',
    value=>value.players=[],value=>delete value.clock,value=>value.clock=[]];
  for(const edit of edits) {
    const {transport,current}=baseline(),payload=unchanged();edit(payload);
    assert.throws(()=>transport.hydrate(payload,scope,current),mismatch);
  }
  assert.throws(()=>createDuelStateTransport().hydrate(unchanged(),scope,state()),mismatch);
  const {transport,current}=baseline();assert.throws(()=>transport.hydrate(unchanged(),scope,{...current,revision:9}),mismatch);
});

test('account, duel and viewer scope changes retire tokens and prohibit reusing old hydrated envelopes',()=>{
  for(const change of [{accountEpoch:2},{duelEpoch:3},{userId:'B'},{duelId:'room-B'},{viewerSide:1},{spectator:true}]) {
    const {transport,current}=baseline(),nextScope={...scope,...change};
    assert.notEqual(duelTransportScope(nextScope),duelTransportScope(scope));
    assert.equal(transport.cursor(nextScope,current),null);
    assert.throws(()=>transport.hydrate(current,nextScope,current),mismatch);
    assert.throws(()=>transport.hydrate(unchanged(),nextScope,current),mismatch);
  }
});

test('a POST state invalidates its compact token and a fresh full GET establishes a new one',()=>{
  const {transport,current}=baseline(),post={...copy(current),revision:9};transport.accept(post,scope);
  assert.equal(transport.cursor(scope,post),null);assert.equal(transport.mode(scope),'compact');
  const next=transport.hydrate(full(post,otherToken),scope,post,{fromGet:true});transport.accept(next,scope);
  assert.equal(transport.cursor(scope,next),otherToken);
});

test('legacy full GETs keep their long-poll mode while unknown transport versions fail closed',()=>{
  const transport=createDuelStateTransport(),current=transport.hydrate(state(),scope,null,{fromGet:true});
  transport.accept(current,scope);assert.equal(transport.mode(scope),'legacy');
  transport.accept(copy(current),scope);assert.equal(transport.mode(scope),'legacy');
  assert.equal(transport.cursor(scope,current),null);
  assert.throws(()=>transport.hydrate({...full(),transport:{version:2,kind:'full',state_token:token}},scope,current),mismatch);
  transport.clear();assert.equal(transport.mode(scope),'unknown');
});

test('a delta restores nested card changes, appended logs and removed metadata before establishing the next baseline',()=>{
  const {transport,current}=baseline(),payload=delta([
    ['set',['players',0,'zones','hand',0,'code'],456],['append',['log'],['summoned']],
    ['delete',['board','viewer_side']],['set',['events'],[]],['set',['players',0,'lp'],7000],
    ['set',['prompt','id'],'p2'],
  ]),next=transport.hydrate(payload,scope,current);
  const expected=state();expected.revision=9;expected.clock=payload.clock;
  expected.players[0].zones.hand[0].code=456;expected.players[0].lp=7000;
  expected.log.push('summoned');delete expected.board.viewer_side;expected.events=[];expected.prompt.id='p2';
  assert.deepEqual(next,expected);assert.equal(Object.hasOwn(next,'transport'),false);
  assert.equal(transport.hydrate(next,scope,current),next,'the application can hydrate the same response before accepting it');
  transport.accept(next,scope);assert.equal(transport.cursor(scope,next),otherToken);
  assert.equal(transport.hydrate(next,scope,next),next,'accepting a response is idempotent');
  payload.changes[1][2].push('mutation');next.players[0].zones.hand[0].code=999;
  const clockOnly={...unchanged(),revision:9,transport:{version:1,kind:'unchanged',base_revision:9,state_token:otherToken}};
  assert.deepEqual(transport.hydrate(clockOnly,scope,next),expected);
});

test('a delta may update viewer settings at the same revision without weakening its token binding',()=>{
  const {transport,current}=baseline(),next=transport.hydrate(delta([['set',['board','theme'],'classic']],8),scope,current);
  transport.accept(next,scope);assert.equal(next.board.theme,'classic');assert.equal(transport.cursor(scope,next),otherToken);
  assert.throws(()=>transport.hydrate(unchanged(),scope,next),mismatch);
});

test('a shifted log window retains only its overlap and newly appended entries',()=>{
  const {transport,current}=baseline(),next=transport.hydrate(delta([['shift',['log'],1,['new step']]]),scope,current);
  assert.deepEqual(next.log,['new step']);assert.deepEqual(current.log,['turn']);
});

test('delta envelopes reject stale or unknown baselines and malformed updates without mutating a valid view',()=>{
  const edits=[value=>value.transport.base_token=otherToken,value=>value.transport.base_revision=7,
    value=>value.revision=7,value=>value.revision=9.5,value=>value.id='other',value=>delete value.clock,
    value=>value.clock=[],value=>value.players=[],value=>value.changes=null,
    value=>value.changes=[['set',[],{}]],value=>value.changes=[['set',['revision'],100]],
    value=>value.changes=[['set',['players',99],{}]],value=>value.changes=[['set',['players','0'],{}]],
    value=>value.changes=[['set',['players',0,'missing','key'],{}]],
    value=>value.changes=[['delete',['players',0]]],value=>value.changes=[['delete',['missing']]],
    value=>value.changes=[['append',['log'],{}]],value=>value.changes=[['append',['prompt'],[]]],
    value=>value.changes=[['shift',['log'],0,[]]],value=>value.changes=[['shift',['log'],2,[]]],
    value=>value.changes=[['shift',['log'],1,{}]],value=>value.changes=[['shift',['log'],.5,[]]],
    value=>value.changes=[['set',['__proto__','polluted'],true]],
    value=>value.changes=[['set',['players',0,'constructor','prototype'],{}]],
    value=>value.changes=[['invalid',['log'],[]]],
  ];
  for (const edit of edits) {
    const {transport,current}=baseline(),payload=delta();edit(payload);
    assert.throws(()=>transport.hydrate(payload,scope,current),mismatch);
    assert.deepEqual(transport.hydrate(unchanged(),scope,current),{...state(),clock:unchanged().clock});
  }
  assert.throws(()=>createDuelStateTransport().hydrate(delta(),scope,state()),mismatch);
  assert.equal({}.polluted,undefined);
});

test('late hydrated deltas cannot cross a viewer change, a mutation barrier or a newer accepted revision',()=>{
  const {transport,current}=baseline(),next=transport.hydrate(delta([['append',['log'],['next']]]),scope,current);
  transport.accept(next,scope);
  const latest=transport.hydrate(full({...copy(next),revision:10},'c'.repeat(64)),scope,next);transport.accept(latest,scope);
  assert.throws(()=>transport.hydrate(next,scope,latest),mismatch);
  assert.throws(()=>transport.hydrate(next,{...scope,userId:'B'},latest),mismatch);
  const another=baseline();another.transport.invalidate();
  assert.throws(()=>another.transport.hydrate(delta(),scope,another.current),mismatch);
});

const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const settle=async()=>{for(let i=0;i<6;i++)await Promise.resolve();};
function readsFixture() {
  const calls=[],timers=new Map();let id=0;
  const reads=createDuelRecoveryReads((scope,{signal})=>{
    const pending=deferred();calls.push({scope,signal,...pending});return pending.promise;
  },{setTimeout:(fn,delay)=>{timers.set(++id,{fn,delay});return id;},clearTimeout:id=>timers.delete(id)});
  const fire=delay=>{const entry=[...timers.entries()].find(([,timer])=>timer.delay===delay);
    assert.ok(entry,`missing ${delay}ms deadline`);timers.delete(entry[0]);entry[1].fn();};
  return {reads,calls,timers,fire};
}

test('simultaneous recovery consumers share one GET and completed snapshots are never cached',async()=>{
  const {reads,calls,timers}=readsFixture(),one=reads.read(scope),two=reads.read(scope);await settle();
  assert.equal(calls.length,1);const payload=full();calls[0].resolve(payload);
  assert.equal(await one,payload);assert.equal(await two,payload);assert.equal(timers.size,0);
  const next=reads.read(scope);await settle();assert.equal(calls.length,2);calls[1].resolve(state());await next;
});

test('cancelling one consumer leaves another recovery alive',async()=>{
  const {reads,calls}=readsFixture(),controller=new AbortController();
  const short=assert.rejects(reads.read(scope,{signal:controller.signal}),error=>error.name==='AbortError'),long=reads.read(scope);
  await settle();controller.abort();await short;assert.equal(calls[0].signal.aborted,false);
  calls[0].resolve(state());assert.deepEqual(await long,state());
});

test('a ten-second consumer deadline does not cancel the longer subscription consumer',async()=>{
  const {reads,calls,fire}=readsFixture(),short=assert.rejects(reads.read(scope,{timeoutMs:10000}),error=>error.name==='TimeoutError');
  const long=reads.read(scope,{timeoutMs:35000});await settle();fire(10000);await short;
  assert.equal(calls[0].signal.aborted,false);calls[0].resolve(state());assert.deepEqual(await long,state());
});

test('losing all consumers aborts the source and cancellation before its start does not issue a GET',async()=>{
  const {reads,calls,timers}=readsFixture(),controller=new AbortController();
  const pending=assert.rejects(reads.read(scope,{signal:controller.signal}),error=>error.name==='AbortError');
  controller.abort();await pending;await settle();assert.equal(calls.length,0);assert.equal(timers.size,0);
  const nextController=new AbortController(),next=assert.rejects(reads.read(scope,{signal:nextController.signal}),error=>error.name==='AbortError');
  await settle();nextController.abort();await next;assert.equal(calls[0].signal.aborted,true);assert.equal(timers.size,0);
});

test('a mutation barrier retains existing consumers but subsequent recovery uses a new GET',async()=>{
  const {reads,calls}=readsFixture(),before=reads.read(scope);await settle();reads.invalidate();
  const after=reads.read(scope),joined=reads.read(scope);await settle();assert.equal(calls.length,2);
  assert.equal(calls[0].signal.aborted,false);calls[0].resolve({revision:7});await before;
  const another=reads.read(scope);await settle();assert.equal(calls.length,2,'old completion must not retire the newer read');
  calls[1].resolve({revision:9});assert.deepEqual(await after,{revision:9});await joined;await another;
});

test('leaving a scope cancels every active and retired request and late completions cannot affect the new scope',async()=>{
  for(const change of [{accountEpoch:2},{duelEpoch:3},{userId:'B'},{duelId:'room-B'},{viewerSide:1},{spectator:true},null]) {
    const {reads,calls}=readsFixture(),one=assert.rejects(reads.read(scope),error=>error.name==='AbortError');await settle();
    reads.invalidate();const two=assert.rejects(reads.read(scope),error=>error.name==='AbortError');await settle();
    let next;if(change)next=reads.read({...scope,...change});else reads.clear();
    await one;await two;assert.equal(calls[0].signal.aborted,true);assert.equal(calls[1].signal.aborted,true);
    calls[0].resolve(state());calls[1].resolve(state());await settle();
    if(next){assert.equal(calls.length,3);calls[2].resolve({revision:20});assert.deepEqual(await next,{revision:20});}
  }
});

test('the source hard deadline settles all consumers even if fetch ignores its abort signal',async()=>{
  const {reads,calls,fire,timers}=readsFixture(),one=assert.rejects(reads.read(scope,{timeoutMs:0}),error=>error.name==='TimeoutError');
  const two=assert.rejects(reads.read(scope,{timeoutMs:50000}),error=>error.name==='TimeoutError');await settle();fire(35000);
  await one;await two;assert.equal(calls[0].signal.aborted,true);assert.equal(timers.size,0);
  calls[0].resolve(state());const next=reads.read(scope);await settle();calls[1].resolve(state());await next;
});

test('an already cancelled consumer cannot interrupt a pending GET belonging to another consumer',async()=>{
  const {reads,calls}=readsFixture(),one=reads.read(scope),controller=new AbortController();await settle();controller.abort();
  await assert.rejects(reads.read(scope,{signal:controller.signal}),error=>error.name==='AbortError');
  assert.equal(calls[0].signal.aborted,false);calls[0].resolve(state());await one;
});
