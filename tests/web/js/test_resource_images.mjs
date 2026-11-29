import test from 'node:test';
import assert from 'node:assert/strict';
import {progressiveCardResourceResolver} from '../../../clients/web/resource-images.js';
import {normalizeResourceURL} from '../../../clients/web/resource-preloader.js';

const origin='http://127.0.0.1:8080',revision='a'.repeat(64);
const full=code=>`/card-image/${code}?locale=zh-CN&style=OCG_TCG&rv=${revision}`;
const tiny=code=>full(code)+'&width=352';
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const settle=()=>new Promise(resolve=>setImmediate(resolve));
function clock() {
  let value=0,id=0;const timers=new Map();
  return {now:()=>value,setTimeout:(callback,delay)=>{const token=++id;timers.set(token,{callback,at:value+delay});return token;},clearTimeout:token=>timers.delete(token),
    async advance(delta){value+=delta;let steps=0;while(true){const due=[...timers].filter(([,item])=>item.at<=value).sort((a,b)=>a[1].at-b[1].at)[0];if(!due)break;if(++steps>100)throw new Error('timer loop');timers.delete(due[0]);due[1].callback();await settle();}await settle();},
    get pending(){return timers.size;}};
}
function image(src) {
  return {src,isConnected:true,getAttribute(name){return name==='src'?this.src:null;},setAttribute(name,value){if(name==='src')this.src=value;}};
}
function fixture({locale='zh-CN',style='OCG_TCG',observer=false,ignoreAbort=false}={}) {
  const time=clock(),document={images:[],querySelectorAll:()=>document.images},cache=new Map(),sources=new Map(),requests=[];
  let objects=0,inflight=0,maximum=0,mutation;
  const key=url=>normalizeResourceURL(url,{origin,locale,style,revision});
  const put=url=>{const source=key(url),blob=`blob:test/${++objects}`;cache.set(source,blob);sources.set(blob,source);return blob;};
  const preloader={resourceURL:url=>cache.get(key(url)) || url,
    originalURL:url=>{if(typeof url!=='string')return url;const [base,...fragments]=url.split('#');return sources.has(base)?sources.get(base)+(fragments.length?'#'+fragments.join('#'):''):url;},
    ensureCards(codes,options) {
      const gate=deferred(),request={codes,options,gate};requests.push(request);inflight++;maximum=Math.max(maximum,inflight);
      if(!ignoreAbort)options.signal.addEventListener('abort',()=>gate.reject(new DOMException('cancelled','AbortError')),{once:true});
      return gate.promise.then(result=>{
        for(const code of codes)put(`/card-image/${code}?locale=${options.locale || locale}&style=${options.style || style}&width=704&rv=${result?.revision || revision}`);
        return result || {revision};
      }).finally(()=>inflight--);
    }};
  const Observer=observer?class {constructor(callback){mutation=callback;}observe(){}disconnect(){mutation=null;}}:null;
  const resolver=progressiveCardResourceResolver({preloader,document,origin,MutationObserver:Observer,...time});
  return {time,document,cache,preloader,resolver,requests,put,mutate:()=>mutation?.(),get maximum(){return maximum;}};
}

test('a cached thumbnail displays immediately and its marker reverses to the wanted full-size card',async()=>{
  const f=fixture(),thumb=f.put(tiny(123)),placeholder=f.resolver.resolve(full(123)),wanted=f.resolver.original(placeholder);
  assert.ok(placeholder.startsWith(thumb+'#ygo-card-full='));const query=new URL(wanted,origin).searchParams;
  assert.equal(query.get('width'),'704');assert.equal(query.get('locale'),'zh-CN');assert.equal(query.get('style'),'OCG_TCG');
  assert.equal(f.resolver.resolve(placeholder),placeholder);assert.equal((placeholder.match(/#ygo-card-full=/g) || []).length,1);
  const reader=image(placeholder),grid=image(f.resolver.resolve(tiny(123)));f.document.images=[reader,grid];
  await f.time.advance(199);assert.equal(f.requests.length,0);await f.time.advance(1);assert.equal(f.requests.length,1);
  assert.deepEqual(f.requests[0].codes,[123]);assert.equal(f.requests[0].options.width,704);
  f.requests[0].gate.resolve();await settle();assert.notEqual(reader.src,placeholder);assert.equal(reader.src,f.preloader.resourceURL(wanted));assert.equal(grid.src,thumb);
});

test('cached full faces and explicit thumbnail requests never enqueue a full download',async()=>{
  const f=fixture(),thumb=f.put(tiny(123)),large=f.put(full(123));
  assert.equal(f.resolver.resolve(full(123)),large);assert.equal(f.resolver.resolve(tiny(123)),thumb);
  f.document.images=[image(large),image(thumb)];await f.time.advance(1000);assert.equal(f.requests.length,0);
});

test('resources outside cards and absent thumbnails keep their normal URLs',async()=>{
  const f=fixture();
  for(const value of [full(123),'/card-image/0','/card-image/123?width=999','/api/duels/private','https://other.example/card-image/123'])assert.equal(f.resolver.resolve(value),value);
  await f.time.advance(1000);assert.equal(f.requests.length,0);
});

test('rendered strings that never enter the DOM do not download a high-resolution card',async()=>{
  const f=fixture();f.put(tiny(123));f.resolver.resolve(full(123));await f.time.advance(200);assert.equal(f.requests.length,0);
});

test('quickly changing cards waits for the newest selection to remain visible for 200 ms',async()=>{
  const f=fixture();f.put(tiny(1));f.put(tiny(2));const reader=image(f.resolver.resolve(full(1)));f.document.images=[reader];
  await f.time.advance(100);reader.src=f.resolver.resolve(full(2));await f.time.advance(199);assert.equal(f.requests.length,0);
  await f.time.advance(1);assert.deepEqual(f.requests[0].codes,[2]);f.requests[0].gate.resolve();await settle();
});

test('multiple visible readers download one face at a time',async()=>{
  const f=fixture();f.put(tiny(1));f.put(tiny(2));f.document.images=[image(f.resolver.resolve(full(1))),image(f.resolver.resolve(full(2)))];
  await f.time.advance(200);assert.equal(f.requests.length,1);f.requests[0].gate.resolve();await settle();assert.equal(f.requests.length,2);
  f.requests[1].gate.resolve();await settle();assert.equal(f.maximum,1);
});

test('a changed language or card cannot be overwritten by a late previous response',async()=>{
  const f=fixture({ignoreAbort:true});f.put(tiny(1));const reader=image(f.resolver.resolve(full(1)));f.document.images=[reader];
  await f.time.advance(200);const latest='/card-image/2?locale=ja-JP&style=RUSH_DUEL&width=704';reader.src=latest;
  f.requests[0].gate.resolve();await settle();assert.equal(reader.src,latest);
});

test('a new modal with the same card is updated by its own queued work rather than the old callback',async()=>{
  const f=fixture({ignoreAbort:true});f.put(tiny(1));const old=image(f.resolver.resolve(full(1)));f.document.images=[old];await f.time.advance(200);
  old.isConnected=false;const fresh=image(f.resolver.resolve(full(1)));f.document.images=[fresh];const placeholder=fresh.src;
  f.requests[0].gate.resolve();await settle();assert.equal(fresh.src,placeholder);
  await f.time.advance(200);assert.notEqual(fresh.src,placeholder);assert.equal(f.requests.length,1);
});

test('removing an active target cancels its request and still debounces the replacement',async()=>{
  const f=fixture({observer:true});f.put(tiny(1));f.put(tiny(2));const reader=image(f.resolver.resolve(full(1)));f.document.images=[reader];await f.time.advance(200);
  reader.src=f.resolver.resolve(full(2));f.mutate();await settle();assert.equal(f.requests[0].options.signal.aborted,true);
  await f.time.advance(199);assert.equal(f.requests.length,1);await f.time.advance(1);assert.deepEqual(f.requests[1].codes,[2]);
  f.requests[1].gate.resolve();await settle();assert.equal(f.maximum,1);
});

test('omitted language and style inherit the cached thumbnail variant and round-trip full intent',()=>{
  const f=fixture({locale:'ja-JP',style:'RUSH_DUEL'});f.put('/card-image/123?width=352');
  const wanted=new URL(f.resolver.original(f.resolver.resolve('/card-image/123')),origin);
  assert.equal(wanted.searchParams.get('locale'),'ja-JP');assert.equal(wanted.searchParams.get('style'),'RUSH_DUEL');assert.equal(wanted.searchParams.get('width'),'704');assert.equal(wanted.searchParams.get('rv'),revision);
});

test('a newer release returned by ensureCards can use the verified full-face alias',async()=>{
  const f=fixture();f.put(tiny(1));const reader=image(f.resolver.resolve(full(1)));f.document.images=[reader];await f.time.advance(200);
  f.requests[0].gate.resolve({revision:'b'.repeat(64)});await settle();assert.ok(reader.src.startsWith('blob:'));assert.ok(!reader.src.includes('#ygo-card-full='));
});

test('simple preloaders can persist the full face through fetchCachedResource',async()=>{
  const f=fixture();f.put(tiny(1));f.preloader.ensureCards=undefined;const fetches=[];
  f.preloader.fetchCachedResource=async(url,options)=>{fetches.push({url,options});f.put(url);};
  const reader=image(f.resolver.resolve(full(1)));f.document.images=[reader];await f.time.advance(200);
  assert.equal(fetches.length,1);assert.equal(new URL(fetches[0].url,origin).searchParams.get('width'),'704');
  assert.ok(!reader.src.includes('#ygo-card-full='));assert.equal(f.requests.length,0);
});

test('programmatic resource fetches recover full intent before fetching a thumbnail placeholder',()=>{
  const f=fixture();f.put(tiny(1));const placeholder=f.resolver.resolve(full(1));
  const fetchURL=f.resolver.original(placeholder);assert.equal(new URL(fetchURL,origin).searchParams.get('width'),'704');
  assert.equal(f.resolver.original(f.resolver.resolve(tiny(1))),normalizeResourceURL(tiny(1),{origin,revision}));
});

test('dispose cancels pending or active work without clearing the preloader cache',async()=>{
  const f=fixture();f.put(tiny(1));const reader=image(f.resolver.resolve(full(1)));f.document.images=[reader];await f.time.advance(200);
  f.resolver.dispose();await settle();assert.equal(f.requests[0].options.signal.aborted,true);assert.equal(f.cache.size,1);
  const idle=fixture();idle.put(tiny(1));idle.document.images=[image(idle.resolver.resolve(full(1)))];idle.resolver.dispose();await idle.time.advance(500);assert.equal(idle.requests.length,0);
});
