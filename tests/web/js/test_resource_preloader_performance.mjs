import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createResourcePreloader,normalizeResourceURL,sha256Bytes,sha256BytesAsync} from '../../../clients/web/resource-preloader.js';

const revision='a'.repeat(64),origin='http://game.invalid';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const memoryStore=values=>({all:async()=>[...values.values()],get:async key=>values.get(key),put:async item=>values.set(item.url,item)});
let nextURL=0;
const options={origin,crypto:null,decode:async()=>{},createObjectURL:()=>`blob:test/${++nextURL}`,revokeObjectURL:()=>{}};

test('HTTP checksum hashes offset buffers and padding boundaries without copying the whole resource',async()=>{
  for(const size of [0,1,55,56,63,64,65,119,120,127,128,129,65536+55]) {
    const backing=Uint8Array.from({length:size+10},(_,i)=>i*31%256),bytes=backing.subarray(3,size+3);
    assert.equal(sha256Bytes(bytes),digest(bytes));
    assert.equal(await sha256BytesAsync(bytes,{budgetMs:0,yieldTask:()=>Promise.resolve()}),digest(bytes));
  }
});

test('large HTTP checksum lets the event loop draw and remains cancellable between batches',async()=>{
  const bytes=new Uint8Array(8*1024*1024);let heartbeat=false;
  const timer=setTimeout(()=>{heartbeat=true;},0);
  try {assert.equal(await sha256BytesAsync(bytes),digest(bytes));assert.equal(heartbeat,true);}
  finally {clearTimeout(timer);}
  const controller=new AbortController();let batches=0;
  await assert.rejects(sha256BytesAsync(bytes,{signal:controller.signal,budgetMs:0,yieldTask:async()=>{batches++;controller.abort();}}),error=>error.name==='AbortError');
  assert.equal(batches,1);
});

test('cached manifest processing scales with resources and pack entries, and same configuration is free',async()=>{
  const size=600,bytes=new Uint8Array([23]),hash=digest(bytes),values=new Map();
  const resources=Array.from({length:size},(_,i)=>({url:`/card-image/${i+1}?width=352&rv=${revision}`,bytes:1,pack_id:'pack-'+Math.floor(i/24)}));
  for(const item of resources) {
    const url=normalizeResourceURL(item.url,{origin,revision});
    values.set(url,{url,blob:new Blob([bytes]),bytes:1,sha256:hash,verified:true,revision});
  }
  const packs=Array.from({length:Math.ceil(size/24)},(_,i)=>({id:'pack-'+i,url:'/pack/'+i,resource_urls:resources.slice(i*24,i*24+24).map(item=>item.url)}));
  const loader=createResourcePreloader({...options,store:memoryStore(values),fetch:async()=>{throw new Error('cached packs must stay offline');}});
  const NativeURL=globalThis.URL;let parsed=0;
  globalThis.URL=class extends NativeURL {constructor(...args){super(...args);parsed++;}};
  try {
    await loader.restore({revision});parsed=0;
    assert.equal((await loader.warmCommon({schema:1,revision,resources,packs})).cacheHits,size);
    assert.ok(parsed<size*12,`${parsed} URL parses for ${size} cached resources`);
    const configured=parsed;for(let i=0;i<20;i++)loader.configure({revision});assert.equal(parsed,configured);
    loader.resourceURL(resources[0].url);const first=parsed;
    for(let frame=0;frame<60;frame++)loader.resourceURL(resources[0].url);
    assert.equal(parsed,first,'repeated texture lookups do not reparse the URL');
  } finally {loader.dispose();globalThis.URL=NativeURL;}
});

test('memoized default card URLs follow language, style and revision changes',async()=>{
  const values=new Map(),bytes=new Uint8Array([23]),hash=digest(bytes),nextRevision='b'.repeat(64);
  for(const [rv,locale,style] of [[revision,'zh-CN','OCG_TCG'],[nextRevision,'ja-JP','RUSH_DUEL']]) {
    const url=normalizeResourceURL('/card-image/123',{origin,revision:rv,locale,style});
    values.set(url,{url,blob:new Blob([bytes]),bytes:1,sha256:hash,verified:true,revision:rv});
  }
  const loader=createResourcePreloader({...options,store:memoryStore(values)});
  try {
    await loader.restore({revision});const first=loader.resourceURL('/card-image/123');
    loader.configure({revision:nextRevision,locale:'ja-JP',style:'RUSH_DUEL'});
    const next=loader.resourceURL('/card-image/123');assert.notEqual(next,first);
    assert.match(loader.originalURL(next),/locale=ja-JP/);assert.match(loader.originalURL(next),/style=RUSH_DUEL/);
    assert.match(loader.originalURL(next),new RegExp('rv='+nextRevision));
  } finally {loader.dispose();}
});

test('pack headers and exact payloads remain correct at arbitrary network chunk boundaries',async()=>{
  const bytes=new Uint8Array(65540);for(let i=0;i<bytes.length;i++)bytes[i]=i%256;
  const hash=digest(bytes),url='/assets/青眼白龙.bin?v='+hash;
  const pack=Buffer.concat([Buffer.from('YGORESOURCEPACK1\n'),Buffer.from(JSON.stringify({url,type:'application/octet-stream',size:bytes.length,sha256:hash})+'\n'),bytes,Buffer.from('\n{"done":true,"count":1}\n')]);
  for(const chunkSize of [1,19,64,4096,pack.length]) {
    const loader=createResourcePreloader({...options,store:memoryStore(new Map()),fetch:async()=>new Response(new ReadableStream({start(controller){for(let i=0;i<pack.length;i+=chunkSize)controller.enqueue(pack.subarray(i,i+chunkSize));controller.close();}}))});
    try {
      assert.equal((await loader.warmCommon({schema:1,revision,resources:[{url,bytes:bytes.length,pack_id:'pack'}],packs:[{id:'pack',url:'/pack',resource_urls:[url]}]})).completed,1);
      assert.deepEqual(new Uint8Array(await (await loader.cachedBlob(url)).arrayBuffer()),bytes);
    } finally {loader.dispose();}
  }
});


test('pack header limits remain enforced for whole and split network chunks',async()=>{
  const body=Buffer.from('YGORESOURCEPACK1\n'+'x'.repeat(65537)+'\n');
  for(const chunkSize of [4096,body.length]) {
    const values=new Map(),loader=createResourcePreloader({...options,store:memoryStore(values),fetch:async()=>new Response(new ReadableStream({start(controller){for(let i=0;i<body.length;i+=chunkSize)controller.enqueue(body.subarray(i,i+chunkSize));controller.close();}}))});
    try {
      await assert.rejects(loader.warmCommon({schema:1,revision,resources:[{url:'/assets/item.bin',bytes:1,pack_id:'pack'}],packs:[{id:'pack',url:'/pack'}]}),/资源包头过大/);
      assert.equal(values.size,0);
    } finally {loader.dispose();}
  }
});
