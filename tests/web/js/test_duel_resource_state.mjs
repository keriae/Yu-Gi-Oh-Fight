import test from 'node:test';
import assert from 'node:assert/strict';
import {createDuelResourceStateQueue} from '../../../clients/web/duel-resource-state.js';

const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const settle=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
const state=(revision,codes)=>({id:'room-A',revision,players:[{zones:{hand:codes.map(code=>({code}))}},{zones:{hand:[{code:0}]}}]});
function fixture() {
  const loaded=new Set(),loads=[],ready=[],busy=[],errors=[],progress=[];let currentScope='A:room-A:1';
  const queue=createDuelResourceStateQueue({scope:()=>currentScope,isCurrent:value=>value===currentScope,
    cardCodes:value=>value.players.flatMap(player=>player.zones.hand.map(card=>card.code)),
    isReady:value=>value.players.every(player=>player.zones.hand.every(card=>!card.code || loaded.has(card.code))),
    ensureCards:async(codes,options)=>{const gate=deferred();loads.push({codes,options,...gate});await gate.promise;codes.forEach(code=>loaded.add(code));},
    onBusy:(value,scope)=>busy.push({value,scope}),onReady:(value,options)=>ready.push({state:value,options}),
    onError:(error,value)=>errors.push({error,state:value}),onProgress:value=>progress.push(value)});
  return {queue,loaded,loads,ready,busy,errors,progress,switchScope:value=>{currentScope=value;}};
}

test('a fully cached public state applies synchronously without a loading pause or download',async()=>{
  const h=fixture(),value=state(1,[123]);h.loaded.add(123);
  const pending=h.queue.enqueue(value,{confirmAction:true});
  assert.equal(h.ready.length,1);assert.equal(h.ready[0].state,value);assert.deepEqual(h.ready[0].options,{confirmAction:true});
  assert.equal(h.loads.length,0);assert.equal(h.queue.pending,false);assert.deepEqual(h.busy,[]);await pending;
});

test('missing public cards pause presentation until the loader finishes and hidden zero codes never load',async()=>{
  const h=fixture(),value=state(1,[123,123,456]);const pending=h.queue.enqueue(value);
  assert.equal(h.queue.pending,true);assert.deepEqual(h.loads[0].codes,[123,456]);assert.equal(h.ready.length,0);
  h.loads[0].options.onProgress({completed:1,total:2});assert.deepEqual(h.progress,[{completed:1,total:2}]);
  h.loads[0].resolve();await pending;
  assert.equal(h.ready[0].state,value);assert.equal(h.queue.pending,false);assert.deepEqual(h.busy.map(value=>value.value),[true,false]);
});

test('new revisions arriving while loading are merged and only the latest complete view applies',async()=>{
  const h=fixture(),first=state(1,[123]),middle=state(2,[123,456]),last=state(3,[123,789]);
  const pending=h.queue.enqueue(first);h.queue.enqueue(middle);h.queue.enqueue(last,{confirmAction:true});
  h.loads[0].resolve();await settle();
  assert.equal(h.ready.length,0);assert.equal(h.loads.length,2);assert.deepEqual(h.loads[1].codes,[123,789]);
  h.loads[1].resolve();await pending;
  assert.deepEqual(h.ready,[{state:last,options:{confirmAction:true}}]);assert.equal(h.queue.pending,false);
  assert.deepEqual(h.busy.map(value=>value.value),[true,false]);
});

test('same-revision viewer and clock updates replace older payloads and carry the latest options',async()=>{
  const h=fixture(),before=state(7,[123]),latest={...state(7,[123,456]),clock:{version:9}};
  const pending=h.queue.enqueue(before,{source:'initial'});h.queue.enqueue(latest,{source:'clock'});
  h.loads[0].resolve();await settle();h.loads[1].resolve();await pending;
  assert.equal(h.ready[0].state,latest);assert.deepEqual(h.ready[0].options,{source:'clock'});
});

test('older revisions are ignored during and after loading without rolling the delivered state back',async()=>{
  const h=fixture(),latest=state(9,[123]);const pending=h.queue.enqueue(latest);
  await h.queue.enqueue(state(8,[456]));assert.equal(h.loads.length,1);
  h.loads[0].resolve();await pending;await h.queue.enqueue(state(7,[789]));
  assert.equal(h.loads.length,1);assert.equal(h.ready.length,1);assert.equal(h.ready[0].state,latest);
});

test('a loading failure retains the newest state and retry completes that state',async()=>{
  const h=fixture(),first=state(1,[123]),latest=state(2,[456]);const pending=h.queue.enqueue(first);
  h.queue.enqueue(latest);h.loads[0].reject(new Error('decode failed'));await pending;
  assert.equal(h.queue.pending,true);assert.equal(h.errors.length,1);assert.equal(h.errors[0].state,latest);assert.equal(h.ready.length,0);
  const retry=h.queue.retry();assert.deepEqual(h.loads[1].codes,[456]);h.loads[1].resolve();await retry;
  assert.equal(h.ready.length,1);assert.equal(h.ready[0].state,latest);assert.equal(h.queue.pending,false);
});

test('polls after a failure only update the latest state until the user explicitly retries',async()=>{
  const h=fixture(),pending=h.queue.enqueue(state(1,[123]));h.loads[0].reject(new Error('network failed'));await pending;
  const latest=state(3,[789]);await h.queue.enqueue(state(2,[456]));await h.queue.enqueue(latest,{confirmAction:true});
  assert.equal(h.loads.length,1);assert.equal(h.errors.length,1);assert.equal(h.queue.pending,true);
  const retry=h.queue.retry();assert.equal(h.loads.length,2);assert.deepEqual(h.loads[1].codes,[789]);
  h.loads[1].resolve();await retry;assert.equal(h.ready[0].state,latest);assert.deepEqual(h.ready[0].options,{confirmAction:true});
});

test('a cached newest view can replace an older missing-card view without downloading that view twice',async()=>{
  const h=fixture(),latest=state(2,[456]);h.loaded.add(456);
  const pending=h.queue.enqueue(state(1,[123]));h.queue.enqueue(latest);h.loads[0].resolve();await pending;
  assert.equal(h.loads.length,1);assert.equal(h.ready[0].state,latest);assert.equal(h.queue.pending,false);
});

test('a failed presentation callback leaves the cached latest state available for retry',async()=>{
  let fail=true;const errors=[],ready=[],value=state(1,[123]);
  const queue=createDuelResourceStateQueue({scope:()=>1,isCurrent:()=>true,isReady:()=>true,cardCodes:()=>[],ensureCards:async()=>{},
    onReady:state=>{if(fail)throw new Error('paint failed');ready.push(state);},onError:error=>errors.push(error)});
  await queue.enqueue(value);assert.equal(queue.pending,true);assert.equal(errors.length,1);
  fail=false;await queue.retry();assert.deepEqual(ready,[value]);assert.equal(queue.pending,false);
});

test('clear aborts the loader and forbids late progress, error and apply callbacks',async()=>{
  const h=fixture(),pending=h.queue.enqueue(state(1,[123]));h.queue.clear();
  assert.equal(h.loads[0].options.signal.aborted,true);assert.equal(h.queue.pending,false);
  h.loads[0].options.onProgress({completed:1});h.loads[0].resolve();await pending;
  assert.equal(h.ready.length,0);assert.equal(h.errors.length,0);assert.equal(h.progress.length,0);
  await h.queue.retry();assert.equal(h.loads.length,1);
});

test('a new account or room scope cancels previous work and may start at an independent lower revision',async()=>{
  const h=fixture(),old=h.queue.enqueue(state(50,[123]));h.switchScope('B:room-B:2');
  const next=state(1,[456]),pending=h.queue.enqueue(next);
  assert.equal(h.loads[0].options.signal.aborted,true);h.loads[0].resolve();await old;
  assert.equal(h.ready.length,0);h.loads[1].resolve();await pending;
  assert.equal(h.ready[0].state,next);assert.equal(h.ready.length,1);
});

test('a scope which is no longer current cannot deliver its completed snapshot',async()=>{
  const h=fixture(),pending=h.queue.enqueue(state(1,[123]));h.switchScope('B:room-B:2');h.loads[0].resolve();await pending;
  assert.equal(h.ready.length,0);assert.equal(h.errors.length,0);
  h.queue.clear();assert.equal(h.queue.pending,false);
});

test('reentrant state delivery can enqueue another cached update without dropping it',async()=>{
  const ready=[],next=state(2,[123]);let queue;
  queue=createDuelResourceStateQueue({scope:()=>1,isCurrent:()=>true,isReady:()=>true,cardCodes:()=>[],ensureCards:async()=>{},
    onReady:value=>{ready.push(value);if(value.revision===1)queue.enqueue(next);}});
  await queue.enqueue(state(1,[123]));assert.deepEqual(ready.map(value=>value.revision),[1,2]);
});
