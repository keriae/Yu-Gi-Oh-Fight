import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createResourcePreloader,normalizeResourceURL,sha256Bytes} from '../../../clients/web/resource-preloader.js';

const revision='a'.repeat(64),nextRevision='b'.repeat(64),origin='http://127.0.0.1:8080';
const encoder=new TextEncoder(),sha=value=>createHash('sha256').update(value).digest('hex');
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function memoryStore() {
  const values=new Map();return {values,all:async()=>[...values.values()],get:async key=>values.get(key),put:async record=>values.set(record.url,record)};
}
function resource(value='fake image',{url,rv=revision}={}) {
  const bytes=encoder.encode(value),hash=sha(bytes);
  return {url:url || '/assets/image.webp?v='+hash,version:hash,bytes:bytes.length,kind:'image',decode:'image',pack_id:'pack-1',_bytes:bytes,_sha:hash,_revision:rv};
}
function manifest(items,rv=revision) {
  return {schema:1,revision:rv,locale:'zh-CN',style:'OCG_TCG',resources:items.map(({_bytes,_sha,_revision,...item})=>item),
    packs:[{id:'pack-1',url:'/api/resources/pack?revision='+rv,count:items.length,resource_urls:items.map(item=>item.url)}]};
}
function packed(items,{badChecksum=false,badIdentity=false,truncate=false}={}) {
  const chunks=[encoder.encode('YGORESOURCEPACK1\n')];
  for(const item of items) {
    chunks.push(encoder.encode(JSON.stringify({url:item.url,type:'image/webp',size:item._bytes.length,sha256:badChecksum?'0'.repeat(64):item._sha,cache_id:badIdentity?'0'.repeat(64):item.cache_id})+'\n'),item._bytes,encoder.encode('\n'));
  }
  chunks.push(encoder.encode(JSON.stringify({done:true,count:items.length})+'\n'));
  const all=Buffer.concat(chunks);return truncate?all.subarray(0,all.length-8):all;
}
function streamed(bytes,chunkSize=7) {
  return new Response(new ReadableStream({start(controller){for(let i=0;i<bytes.length;i+=chunkSize)controller.enqueue(bytes.subarray(i,i+chunkSize));controller.close();}}),{headers:{'Content-Type':'application/octet-stream'}});
}
function client(options={}) {
  let count=0;const revoked=[];
  return createResourcePreloader({origin,store:memoryStore(),crypto:null,decode:async()=>{},createObjectURL:()=>`blob:test/${++count}`,revokeObjectURL:url=>revoked.push(url),...options});
}

test('SHA-256 remains correct without secure-context WebCrypto',()=>{
  for(const value of ['', 'abc', '青眼白龙', 'x'.repeat(1000000)]) {
    const bytes=encoder.encode(value);assert.equal(sha256Bytes(bytes),sha(bytes));
  }
});

test('streamed resource packs report real downloads and wait for decode before marking ready',async()=>{
  const item=resource(),metadata=manifest([item]),decodeGate=deferred(),decoding=deferred(),events=[],store=memoryStore();
  const preloader=client({store,fetch:async()=>streamed(packed([item])),decode:async()=>{decoding.resolve();await decodeGate.promise;}});
  const loading=preloader.warmCommon(metadata,{onProgress:event=>events.push(event)});
  await decoding.promise;
  assert.equal(events.at(-1).phase,'decode');assert.equal(events.at(-1).completed,0);assert.equal(store.values.size,0);
  decodeGate.resolve();const result=await loading;
  assert.equal(result.completed,1);assert.equal(store.values.size,1);assert.equal(events.at(-1).phase,'complete');
  assert.equal(events.at(-1).downloadedBytes,packed([item]).length);
  assert.equal(events.at(-1).readyBytes,item._bytes.length);
  assert.match(preloader.resourceURL(item.url),/^blob:test\//);
});

test('a new page restores persistent blobs and entirely cached packs make zero downloads',async()=>{
  const store=memoryStore(),item=resource(),metadata=manifest([item]);let requests=0;
  const first=client({store,fetch:async()=>{requests++;return streamed(packed([item]));}});
  await first.warmCommon(metadata);first.dispose();assert.equal(store.values.size,1);
  const next=client({store,fetch:async()=>{throw new Error('cached pack must not download');}});
  await next.restore({revision});assert.equal(await next.hasResource(item.url),true);
  assert.match(next.resourceURL(item.url),/^blob:test\//);
  const progress=[];const result=await next.warmCommon(metadata,{onProgress:value=>progress.push(value)});
  assert.equal(requests,1);assert.equal(result.cacheHits,1);assert.equal(progress.at(-1).downloadedBytes,0);
});

test('validated static content URLs also satisfy current release URLs without downloads',async()=>{
  const item=resource('nested image',{url:'/assets/nested/native.png?v='+sha(encoder.encode('nested image'))}),store=memoryStore();
  const preloader=client({store,fetch:async()=>streamed(packed([item]))});await preloader.warmCommon(manifest([item]));
  const cached=preloader.resourceURL(item.url),oldRV=`/assets/nested/native.png?rv=${revision}`,newRV=`/assets/nested/native.png?rv=${nextRevision}`;
  assert.equal(preloader.resourceURL(oldRV),cached);
  preloader.configure({revision:nextRevision});assert.equal(preloader.resourceURL(newRV),newRV);
  const offline=client({store,fetch:async()=>{throw new Error('validated static resource must remain offline');}});
  await offline.warmCommon(manifest([item],nextRevision));
  assert.match(offline.resourceURL(newRV),/^blob:test\//);assert.equal(await (await offline.fetchCachedResource(newRV)).text(),'nested image');
});

test('resource query ordering, default full card width and matching content versions share a restored blob',async()=>{
  const item=resource('full card',{url:`/card-image/123?rv=${revision}&width=704&style=OCG_TCG&locale=zh-CN`});
  const preloader=client({fetch:async()=>streamed(packed([item]))});await preloader.warmCommon(manifest([item]));
  const full=preloader.resourceURL(item.url);
  assert.equal(preloader.resourceURL(`/card-image/123?locale=zh-CN&style=OCG_TCG&rv=${revision}`),full);
  assert.equal(preloader.resourceURL(`/card-image/123?v=${item._sha}&locale=zh-CN&style=OCG_TCG`),full);
  assert.equal(preloader.resourceURL(`/card-image/123?width=352&rv=${revision}`),`/card-image/123?width=352&rv=${revision}`);
  assert.equal(preloader.resourceURL('/api/duels/private'),'/api/duels/private');
  assert.equal(preloader.resourceURL('https://other.example/assets/image.webp'),'https://other.example/assets/image.webp');
  assert.equal(normalizeResourceURL('/api/preferences',{origin}),null);
});

test('changed resource revisions coexist permanently and cannot reuse an old card render',async()=>{
  const store=memoryStore(),first=resource('first',{url:`/card-image/123?rv=${revision}`}),second=resource('second',{url:`/card-image/123?rv=${nextRevision}`});
  let current=[first];const preloader=client({store,fetch:async()=>streamed(packed(current))});
  await preloader.warmCommon(manifest(current));const firstURL=preloader.resourceURL(first.url);
  current=[second];preloader.configure({revision:nextRevision});assert.equal(preloader.resourceURL(second.url),second.url);
  await preloader.warmCommon(manifest(current,nextRevision));assert.notEqual(preloader.resourceURL(second.url),firstURL);
  assert.equal(preloader.resourceURL(first.url),firstURL);assert.equal(store.values.size,2);
});

test('unchanged render identities survive release updates without re-downloading or duplicating stored blobs',async()=>{
  const store=memoryStore(),identity='c'.repeat(64),first={...resource('same card',{url:`/card-image/123?rv=${revision}`}),cache_id:identity};
  let requests=0;const preloader=client({store,fetch:async()=>{requests++;return streamed(packed([first]));}});
  await preloader.warmCommon(manifest([first]));
  const second={...first,url:`/card-image/123?rv=${nextRevision}`};
  const result=await preloader.warmCommon(manifest([second],nextRevision));
  assert.equal(requests,1);assert.equal(result.cacheHits,1);assert.match(preloader.resourceURL(second.url),/^blob:test\//);
  assert.equal(store.values.size,2);assert.equal([...store.values.values()].filter(record=>record.blob instanceof Blob).length,1);
  preloader.dispose();
  const restored=client({store,fetch:async()=>{throw new Error('restored alias must not download');}});
  await restored.restore({revision:nextRevision});assert.equal(await restored.hasResource(second.url),true);
  const third={...first,url:`/card-image/123?rv=${'d'.repeat(64)}`};
  assert.equal((await restored.warmCommon(manifest([third],'d'.repeat(64)))).cacheHits,1);
  assert.equal([...store.values.values()].filter(record=>record.blob instanceof Blob).length,1);
});

test('a changed same-address card switches blobs after decode while old scenes keep their bytes until disposal',async()=>{
  const url=`/card-image/123?rv=${revision}`,old={...resource('old card',{url}),cache_id:'c'.repeat(64)},next={...resource('new card',{url}),cache_id:'d'.repeat(64)};
  const store=memoryStore(),blobs=new Map(),revoked=[],decoding=deferred(),decoded=deferred();let current=old,requests=0,objectId=0;
  const loader=client({store,createObjectURL:blob=>{const value=`blob:test/${++objectId}`;blobs.set(value,blob);return value;},revokeObjectURL:value=>revoked.push(value),
    fetch:async()=>{requests++;return streamed(packed([current]));},decode:async blob=>{if(await blob.text()==='new card'){decoding.resolve();await decoded.promise;}}});
  await loader.warmCommon(manifest([old]));const oldURL=loader.resourceURL(url);
  current=next;const loading=loader.warmCommon(manifest([next]));await decoding.promise;
  assert.equal(loader.resourceURL(url),oldURL);decoded.resolve();await loading;
  const newURL=loader.resourceURL(url);assert.notEqual(newURL,oldURL);assert.equal(await loader.cachedBlob(url).then(blob=>blob.text()),'new card');
  assert.equal(await blobs.get(oldURL).text(),'old card');assert.equal(await blobs.get(newURL).text(),'new card');assert.deepEqual(revoked,[]);
  assert.equal(loader.originalURL(newURL),normalizeResourceURL(url,{origin,revision}));
  const obsoleteContentURL=`/card-image/123?v=${old._sha}`;assert.equal(loader.resourceURL(obsoleteContentURL),obsoleteContentURL);
  await assert.rejects(loader.warmCommon(manifest([old])),/资源缓存版本不匹配/);assert.equal(requests,3);
  assert.equal(loader.resourceURL(url),newURL);loader.dispose();assert.deepEqual(new Set(revoked),new Set([oldURL,newURL]));
  assert.equal(store.values.size,1);
});

test('changed render identity with identical bytes retains the existing object URL',async()=>{
  const url=`/card-image/123?rv=${revision}`,first={...resource('unchanged pixels',{url}),cache_id:'c'.repeat(64)},next={...first,cache_id:'d'.repeat(64)};
  const store=memoryStore();let current=first,created=0,decoded=0;
  const loader=client({store,createObjectURL:()=>`blob:test/${++created}`,fetch:async()=>streamed(packed([current])),decode:async()=>{decoded++;}});
  await loader.warmCommon(manifest([first]));const original=loader.resourceURL(url);
  current=next;await loader.warmCommon(manifest([next]));assert.equal(loader.resourceURL(url),original);assert.equal(created,1);assert.equal(decoded,2);
  assert.equal([...store.values.values()][0].cache_id,next.cache_id);
});

test('simultaneous preload subscribers share one request and cancelling one preserves the other',async()=>{
  const item=resource(),metadata=manifest([item]),gate=deferred();let requests=0,underlyingSignal;
  const preloader=client({fetch:async(_url,{signal})=>{requests++;underlyingSignal=signal;await gate.promise;return streamed(packed([item]));}});
  const controller=new AbortController();
  const one=preloader.warmCommon(metadata,{signal:controller.signal}),two=preloader.warmCommon(metadata);
  const cancelled=assert.rejects(one,error=>error.name==='AbortError');await tick();controller.abort();await cancelled;
  assert.equal(underlyingSignal.aborted,false);gate.resolve();assert.equal((await two).completed,1);assert.equal(requests,1);
});

test('cancellation while a streaming body waits stops the reader and leaves no incomplete cache record',async()=>{
  const store=memoryStore(),item=resource(),metadata=manifest([item]),started=deferred();let cancelled=false;
  const preloader=client({store,fetch:async()=>new Response(new ReadableStream({start(controller){controller.enqueue(encoder.encode('YGORESOURCEPACK1\n'));started.resolve();},cancel(){cancelled=true;}}))});
  const controller=new AbortController(),loading=preloader.warmCommon(metadata,{signal:controller.signal});
  const rejected=assert.rejects(loading,error=>error.name==='AbortError');await started.promise;controller.abort();await rejected;await tick();
  assert.equal(cancelled,true);assert.equal(store.values.size,0);
});

test('invalid checksums and incomplete packs never report complete or persist invalid resources',async()=>{
  for(const options of [{badChecksum:true},{truncate:true}]) {
    const store=memoryStore(),item=resource(),events=[];
    const preloader=client({store,fetch:async()=>streamed(packed([item],options))});
    await assert.rejects(preloader.warmCommon(manifest([item]),{onProgress:event=>events.push(event)}));
    assert.equal(events.some(event=>event.phase==='complete'),false);
    if(options.badChecksum)assert.equal(store.values.size,0);
  }
});

test('a packet from a different render identity cannot populate the new identity cache',async()=>{
  const item={...resource(),cache_id:'c'.repeat(64)},store=memoryStore();
  const preloader=client({store,fetch:async()=>streamed(packed([item],{badIdentity:true}))});
  await assert.rejects(preloader.warmCommon(manifest([item])),/资源缓存版本不匹配/);assert.equal(store.values.size,0);
});

test('ensureCards de-duplicates both players card codes and requests their full-resolution locale and style',async()=>{
  const item=resource('card',{url:`/card-image/123?locale=ja-JP&style=RUSH_DUEL&width=704&rv=${revision}`}),urls=[];
  const metadata={...manifest([item]),locale:'ja-JP',style:'RUSH_DUEL'};
  const preloader=client({fetch:async url=>{urls.push(url);return url.startsWith('/api/resources/cards?')?Response.json(metadata):streamed(packed([item]));}});
  const result=await preloader.ensureCards([123,123,0,null],{locale:'ja-JP',style:'RUSH_DUEL',width:704});
  assert.equal(result.completed,1);const query=new URL(urls[0],origin).searchParams;
  assert.equal(query.get('codes'),'123');assert.equal(query.get('width'),'704');assert.equal(query.get('locale'),'ja-JP');assert.equal(query.get('style'),'RUSH_DUEL');
});

test('only an unavailable preload manifest permits old-server compatibility; missing packs stay retryable failures',async()=>{
  const unsupported=client({fetch:async()=>new Response('',{status:404})});assert.deepEqual(await unsupported.warmCommon(),{unsupported:true});
  const item=resource(),preloader=client({fetch:async url=>url.startsWith('/api/resources/preload?')?Response.json(manifest([item])):new Response('',{status:404})});
  await assert.rejects(preloader.warmCommon(),error=>error.status===404);
});

test('storage quota failures retain usable page blobs without pretending they were persisted',async()=>{
  const item=resource(),store={all:async()=>[],get:async()=>undefined,put:async()=>{throw new Error('quota exceeded');}};
  const preloader=client({store,fetch:async()=>streamed(packed([item]))});const result=await preloader.warmCommon(manifest([item]));
  assert.equal(result.persistent,false);assert.match(preloader.resourceURL(item.url),/^blob:test\//);
});

test('only content-versioned public catalogs can be retained while accounts and configuration remain live',async()=>{
  const item=resource('{"items":[]}',{url:'/api/academy?v='+sha(encoder.encode('{"items":[]}'))});
  const preloader=client({fetch:async()=>streamed(packed([item]))});await preloader.warmCommon(manifest([item]));
  assert.match(preloader.resourceURL(item.url),/^blob:test\//);
  for(const url of ['/api/academy','/api/config?v='+item._sha,'/api/cache-manifest?v='+item._sha,'/api/preferences?v='+item._sha,'/api/duels/room?v='+item._sha])assert.equal(normalizeResourceURL(url,{origin}),null);
});

test('blob URLs reverse to their versioned source and cached CSS resolves image and font URLs on HTTP',async()=>{
  const image=resource(),css=resource(`body {background:url("${image.url}")} .icon {mask:url('/assets/not-cached.svg')} @font-face {src:url('./font.woff2')}`,
    {url:'/style.css?v='+sha(encoder.encode(`body {background:url("${image.url}")} .icon {mask:url('/assets/not-cached.svg')} @font-face {src:url('./font.woff2')}`))});
  const blobs=new Map();let count=0;
  const preloader=client({createObjectURL:blob=>{const url=`blob:test/${++count}`;blobs.set(url,blob);return url;},fetch:async()=>streamed(packed([image,css]))});
  await preloader.warmCommon(manifest([image,css]));
  const imageURL=preloader.resourceURL(image.url);assert.equal(preloader.originalURL(imageURL),image.url);
  assert.equal(preloader.originalURL(imageURL+'#view'),image.url+'#view');
  let href='/style.css';const link={getAttribute:()=>href,setAttribute:(_name,value)=>{href=value;}};
  const document={querySelectorAll:()=>[link]};assert.deepEqual(await preloader.applyStylesheets(document),{applied:1});
  const compiled=await blobs.get(href).text();assert.ok(compiled.includes(imageURL));assert.ok(compiled.includes('/assets/not-cached.svg'));assert.ok(compiled.includes('url("/font.woff2")'));
  assert.equal(preloader.originalURL(href),css.url);const original=href;await preloader.applyStylesheets(document);assert.equal(href,original);
});

test('on-demand versioned public fetches become durable and cached media ranges retain exact bytes',async()=>{
  const store=memoryStore(),bytes=encoder.encode('0123456789'),url='/assets/clip.ogg?v='+sha(bytes);let requests=0;
  const preloader=client({store,fetch:async requested=>{assert.equal(requested,url);requests++;return new Response(bytes,{headers:{'Content-Type':'audio/ogg'}});}});
  const first=await preloader.fetchCachedResource(url);assert.equal(await first.text(),'0123456789');assert.equal(store.values.size,1);
  const range=await preloader.fetchCachedResource(url,{headers:{Range:'bytes=2-5'}});
  assert.equal(range.status,206);assert.equal(range.headers.get('Content-Range'),'bytes 2-5/10');assert.equal(await range.text(),'2345');
  const head=await preloader.fetchCachedResource(url,{method:'HEAD'});assert.equal(head.headers.get('Content-Length'),'10');assert.equal(await head.text(),'');
  assert.equal(requests,1);
});
