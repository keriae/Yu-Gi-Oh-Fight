/** Durable, versioned resource blobs. IndexedDB also works on ordinary HTTP. */
export const RESOURCE_DATABASE = 'ygo-fight-resources-v1';
const abortError = () => new DOMException('资源加载已取消', 'AbortError');
const digestPattern = /^[a-f0-9]{64}$/;
const publicCatalogPaths=new Set(['/api/academy','/api/puzzles','/api/appearance','/api/settings/resources']);
const rotate = (value, bits) => (value >>> bits) | (value << (32 - bits));
const shaConstants = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];

// crypto.subtle is unavailable on HTTP/IP origins; use the same checksum and
// let long hashes yield so the loading UI and an existing duel can still draw.
function sha256Work(input) {
  const bytes=input instanceof Uint8Array?input:new Uint8Array(input),whole=bytes.length-bytes.length%64;
  const tail=new Uint8Array(bytes.length-whole<56?64:128);
  tail.set(bytes.subarray(whole));tail[bytes.length-whole]=128;
  const tailView=new DataView(tail.buffer);
  tailView.setUint32(tail.length-8,Math.floor(bytes.length/0x20000000));
  tailView.setUint32(tail.length-4,bytes.length*8);
  return {whole,view:new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),tail:tailView,
    state:new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]),words:new Uint32Array(64)};
}
function sha256Block({state,words},view,offset) {
  for(let i=0;i<16;i++)words[i]=view.getUint32(offset+i*4);
  for(let i=16;i<64;i++) {
    const a=words[i-15],b=words[i-2];
    words[i]=words[i-16]+(rotate(a,7)^rotate(a,18)^(a>>>3))+words[i-7]+(rotate(b,17)^rotate(b,19)^(b>>>10));
  }
  let a=state[0],b=state[1],c=state[2],d=state[3],e=state[4],f=state[5],g=state[6],h=state[7];
  for(let i=0;i<64;i++) {
    const first=(h+(rotate(e,6)^rotate(e,11)^rotate(e,25))+((e&f)^(~e&g))+shaConstants[i]+words[i])>>>0;
    const second=((rotate(a,2)^rotate(a,13)^rotate(a,22))+((a&b)^(a&c)^(b&c)))>>>0;
    h=g;g=f;f=e;e=(d+first)>>>0;d=c;c=b;b=a;a=(first+second)>>>0;
  }
  state[0]+=a;state[1]+=b;state[2]+=c;state[3]+=d;state[4]+=e;state[5]+=f;state[6]+=g;state[7]+=h;
}
function sha256Finish(work) {
  for(let offset=0;offset<work.tail.byteLength;offset+=64)sha256Block(work,work.tail,offset);
  return Array.from(work.state,value=>value.toString(16).padStart(8,'0')).join('');
}
export function sha256Bytes(input) {
  const work=sha256Work(input);
  for(let offset=0;offset<work.whole;offset+=64)sha256Block(work,work.view,offset);
  return sha256Finish(work);
}
export async function sha256BytesAsync(input,{signal,yieldTask=()=>new Promise(resolve=>setTimeout(resolve,0)),budgetMs=4}={}) {
  if(signal?.aborted)throw signal.reason || abortError();
  const work=sha256Work(input);let started=performance.now();
  for(let offset=0;offset<work.whole;offset+=64) {
    sha256Block(work,work.view,offset);
    if((offset&16383)===16320 && performance.now()-started>=budgetMs) {
      await yieldTask();
      if(signal?.aborted)throw signal.reason || abortError();
      started=performance.now();
    }
  }
  return sha256Finish(work);
}

export function createResourceStore(indexedDB = globalThis.indexedDB) {
  let opening = null;
  function database() {
    if(!opening) opening = new Promise((resolve,reject)=>{
      if(!indexedDB) return reject(new Error('浏览器持久存储不可用'));
      const request = indexedDB.open(RESOURCE_DATABASE,1);
      request.onupgradeneeded=()=>{
        if(!request.result.objectStoreNames.contains('resources')) request.result.createObjectStore('resources',{keyPath:'url'});
      };
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error || new Error('浏览器持久存储不可用'));
      request.onblocked=()=>reject(new Error('浏览器资源缓存正在被其他页面使用'));
    });
    return opening;
  }
  async function operation(mode, action) {
    const db=await database();
    return new Promise((resolve,reject)=>{
      const transaction=db.transaction('resources',mode),request=action(transaction.objectStore('resources'));
      let result;
      request.onsuccess=()=>{result=request.result;};
      transaction.oncomplete=()=>resolve(result);
      transaction.onerror=transaction.onabort=()=>reject(transaction.error || request.error || new Error('资源缓存写入失败'));
    });
  }
  return {get:url=>operation('readonly',store=>store.get(url)),
    put:record=>operation('readwrite',store=>store.put(record)),
    all:()=>operation('readonly',store=>store.getAll())};
}

export function normalizeResourceURL(value,{origin=globalThis.location?.origin || 'https://resources.invalid',locale='zh-CN',style='OCG_TCG',revision=null}={}) {
  if(typeof value!=='string' || /[\\\u0000-\u001f]/.test(value) || value.startsWith('//')) return null;
  let url;try{url=new URL(value,origin);}catch{return null;}
  if(url.origin!==origin || !url.pathname.startsWith('/'))return null;
  if(url.pathname.startsWith('/api/') && (!publicCatalogPaths.has(url.pathname) || !digestPattern.test(url.searchParams.get('v') || '')))return null;
  if(/^\/card-image\/\d+$/.test(url.pathname)) {
    if(!url.searchParams.has('locale'))url.searchParams.set('locale',locale);
    if(!url.searchParams.has('style'))url.searchParams.set('style',style);
    if(!url.searchParams.has('width'))url.searchParams.set('width','704');
    if(!url.searchParams.has('v') && !url.searchParams.has('rv') && revision)url.searchParams.set('rv',revision);
  }
  url.searchParams.sort();return url.pathname+url.search;
}

async function decodeResource(blob, descriptor) {
  if(descriptor.decode==='none' || descriptor.decode===false)return;
  if(blob.type.startsWith('image/')) {
    if(!globalThis.Image)return;
    const url=URL.createObjectURL(blob),image=new Image();
    try {
      await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(new Error('资源图片无法解码'));image.src=url;});
      if(image.decode)await image.decode();
    } finally {URL.revokeObjectURL(url);}
  } else if(/\.(?:woff2?|otf|ttf)(?:\?|$)/.test(descriptor.url) && globalThis.FontFace) {
    await new FontFace('ResourcePreloadProbe',await blob.arrayBuffer()).load();
  }
}

class PackReader {
  constructor(response,onBytes,signal) {
    this.reader=response.body?.getReader?.();this.response=response;this.onBytes=onBytes;this.signal=signal;
    this.chunk=new Uint8Array();this.offset=0;this.ended=false;this.bytes=0;this.decoder=new TextDecoder();
    this.cancel=()=>{try{this.reader?.cancel?.(signal.reason).catch?.(()=>{});}catch{}};
    signal?.addEventListener('abort',this.cancel,{once:true});
  }
  async fill() {
    if(this.signal?.aborted)throw this.signal.reason || abortError();
    if(this.offset<this.chunk.length)return true;
    if(this.ended)return false;
    const next=this.reader?await this.reader.read():{value:new Uint8Array(await this.response.arrayBuffer()),done:false};
    if(this.signal?.aborted)throw this.signal.reason || abortError();
    if(!this.reader)this.ended=true;
    if(next.done){this.ended=true;return false;}
    this.chunk=next.value;this.offset=0;this.bytes+=this.chunk.length;this.onBytes?.(this.bytes);
    if(!this.chunk.length)return this.fill();
    return true;
  }
  async line() {
    let pieces=null,size=0;
    while(await this.fill()) {
      const end=this.chunk.indexOf(10,this.offset),stop=end<0?this.chunk.length:end;
      const part=this.chunk.subarray(this.offset,stop);size+=part.length;
      if(size>65536)throw new Error('资源包头过大');
      this.offset=end<0?stop:end+1;
      if(end>=0) {
        if(!pieces)return this.decoder.decode(part);
        pieces.push(part);const bytes=new Uint8Array(size);let offset=0;
        for(const piece of pieces){bytes.set(piece,offset);offset+=piece.length;}
        return this.decoder.decode(bytes);
      }
      (pieces ||= []).push(part);
    }
    throw new Error('资源包未完整收到');
  }
  async exact(size) {
    if(size>0 && await this.fill() && this.chunk.length-this.offset>=size) {
      const result=this.chunk.subarray(this.offset,this.offset+size);this.offset+=size;return result;
    }
    const result=new Uint8Array(size);let filled=0;
    while(filled<size && await this.fill()) {
      const count=Math.min(size-filled,this.chunk.length-this.offset);
      result.set(this.chunk.subarray(this.offset,this.offset+count),filled);this.offset+=count;filled+=count;
    }
    if(filled!==size)throw new Error('资源包内容未完整收到');return result;
  }
  async close(){this.signal?.removeEventListener('abort',this.cancel);try{await this.reader?.cancel?.();}catch{}}
}

export function createResourcePreloader({fetch:fetchResource=globalThis.fetch?.bind(globalThis),indexedDB=globalThis.indexedDB,
  store=createResourceStore(indexedDB),origin=globalThis.location?.origin || 'https://resources.invalid',
  createObjectURL=blob=>URL.createObjectURL(blob),revokeObjectURL=url=>URL.revokeObjectURL(url),
  decode=decodeResource,crypto=globalThis.crypto,timeoutMs=120000,concurrency=2}={}) {
  const records=new Map(),identities=new Map(),objectURLs=new Map(),retiredObjectURLs=new Set(),originalURLs=new Map(),stylesheetURLs=new Map(),aliases=new Map(),shared=new Map(),requestCleanups=new WeakMap();
  let locale='zh-CN',style='OCG_TCG',revision=null,disposed=false,persistent=true,restoring=null;
  // Repeated texture/DOM lookups mostly use the same source strings. Keep the
  // normalization cache bounded; resolved aliases still follow current records.
  const normalizedURLs=new Map();
  const normalize=value=>{
    if(typeof value!=='string')return null;
    if(normalizedURLs.has(value))return normalizedURLs.get(value);
    const key=normalizeResourceURL(value,{origin,locale,style,revision});
    if(normalizedURLs.size>=8192)normalizedURLs.clear();
    normalizedURLs.set(value,key);return key;
  };
  const emit=(callback,event)=>{try{callback?.({...event});}catch{}};
  function configure(options={}) {
    const nextLocale=options.locale || locale,nextStyle=options.style || style,
      nextRevision=digestPattern.test(options.revision || '')?options.revision:revision;
    if(nextLocale===locale && nextStyle===style && nextRevision===revision)return;
    locale=nextLocale;style=nextStyle;revision=nextRevision;normalizedURLs.clear();
    for(const record of records.values())if(record.revision===revision)register(record);
  }
  function register(record) {
    const key=normalize(record.url);if(!key || !(record.blob instanceof Blob))return;
    const previousRecord=records.get(key);
    if(previousRecord && previousRecord.sha256!==record.sha256 && objectURLs.has(key)) {
      // Existing scenes can still hold the old URL. Switch new lookups now,
      // but keep those old bytes available until this page is disposed.
      retiredObjectURLs.add(objectURLs.get(key));objectURLs.delete(key);
    }
    if(previousRecord?.cache_id!==record.cache_id && identities.get(previousRecord?.cache_id)===key)identities.delete(previousRecord.cache_id);
    records.set(key,record);
    if(digestPattern.test(record.cache_id || ''))identities.set(record.cache_id,key);
    if(!objectURLs.has(key)) {
      const objectURL=createObjectURL(record.blob);objectURLs.set(key,objectURL);originalURLs.set(objectURL,key);
    }
    const raw=new URL(key,origin),bare=new URL(key,origin);bare.searchParams.delete('v');bare.searchParams.delete('rv');
    const aliasKey=normalizeResourceURL(bare.pathname+bare.search,{origin,locale,style}),previous=aliases.get(aliasKey);
    if(!previous || previous.revision!==revision || record.revision===revision)aliases.set(aliasKey,{key,revision:record.revision});
    if(digestPattern.test(record.sha256 || '')) {
      raw.searchParams.delete('rv');raw.searchParams.set('v',record.sha256);
      aliases.set(normalize(raw.pathname+raw.search),{key,revision:record.revision,content:true,sha256:record.sha256});
    }
    if(!bare.pathname.startsWith('/api/') && digestPattern.test(record.revision || '') && new URL(key,origin).searchParams.has('v')) {
      const versioned=new URL(bare);versioned.searchParams.set('rv',record.revision);
      aliases.set(normalize(versioned.pathname+versioned.search),{key,revision:record.revision,versioned:true});
    }
    return record;
  }
  function recordKey(url) {
    const key=normalize(originalURL(url));if(!key)return null;if(records.has(key))return key;
    const alias=aliases.get(key);
    if(alias?.content && records.get(alias.key)?.sha256!==alias.sha256)return key;
    return alias && (alias.content || alias.versioned || revision && alias.revision===revision)?alias.key:key;
  }
  async function readRecord(url) {
    const key=recordKey(url);if(!key)return null;
    if(records.has(key))return records.get(key);
    try {
      const found=await storedRecord(await store.get(key));if(found)return register(found);
    } catch {persistent=false;}
    return null;
  }
  async function storedRecord(record,known=null) {
    if(!record?.verified)return null;
    if(record.blob instanceof Blob && record.blob.size===record.bytes)return {...record,storage_url:record.storage_url || record.url};
    if(typeof record.cache_ref!=='string')return null;
    const source=known?known.get(record.cache_ref):await store.get(record.cache_ref);
    if(!source?.verified || !(source.blob instanceof Blob) || source.blob.size!==record.bytes || source.sha256!==record.sha256)return null;
    return {...record,blob:source.blob,storage_url:source.url};
  }
  async function readDescriptor(descriptor) {
    const key=normalize(descriptor.url),identity=descriptor.cache_id;
    const exact=await readRecord(descriptor.url);
    if(exact && (!identity || exact.cache_id===identity))return exact;
    const matched=digestPattern.test(identity || '')?records.get(identities.get(identity)):null;
    const previous=matched?.cache_id===identity?matched:null;
    if(!previous)return null;
    const record={...previous,url:key,revision:descriptor.revision || revision,storedAt:Date.now(),
      storage_url:previous.storage_url || previous.url,cache_id:identity};
    // A new release URL points to the existing blob, avoiding a second stored
    // copy as well as a second download. Old release records remain intact.
    try {await store.put({...record,blob:undefined,cache_ref:record.storage_url});}catch{persistent=false;}
    return register(record);
  }
  async function restore(options={}) {
    configure(options);
    if(!restoring)restoring=(async()=>{
      try {
        const all=await store.all(),known=new Map(all.map(record=>[record.url,record]));
        for(const value of all) {
          const record=await storedRecord(value,known);if(record)register(record);
        }
      } catch {persistent=false;}
      return {count:records.size,persistent};
    })();
    return restoring;
  }
  function resourceURL(url) {
    if(disposed)return url;
    const key=recordKey(url),cached=key && objectURLs.get(key);
    if(!cached)return url;
    let fragment='';if(url.includes('#'))try{fragment=new URL(url,origin).hash;}catch{}
    return cached+fragment;
  }
  function originalURL(url) {
    if(typeof url!=='string')return url;
    const offset=url.indexOf('#'),base=offset<0?url:url.slice(0,offset),original=originalURLs.get(base);
    return original?original+(offset<0?'':url.slice(offset)):url;
  }
  async function applyStylesheets(document=globalThis.document) {
    let applied=0;
    for(const link of document?.querySelectorAll?.('link[rel="stylesheet"][href]') || []) {
      const source=originalURL(link.getAttribute?.('href') || link.href),record=await readRecord(source);
      if(!record)continue;
      const text=(await record.blob.text()).replace(/url\(\s*(?:(["'])(.*?)\1|([^\s"'()]+))\s*\)/gi,(match,_quote,quoted,plain)=>{
        const value=quoted ?? plain;
        if(/^(?:data:|blob:|https?:\/\/|\/\/|#)/i.test(value))return match;
        let resolved;try{resolved=new URL(value,new URL(source,origin));}catch{return match;}
        const path=resolved.pathname+resolved.search+resolved.hash;
        const cached=resourceURL(path);return `url("${cached.replaceAll('"','%22')}")`;
      });
      const old=stylesheetURLs.get(record.url);let compiled=old?.url;
      if(!old || old.text!==text) {
        if(old)retiredObjectURLs.add(old.url);
        compiled=createObjectURL(new Blob([text],{type:'text/css'}));
        stylesheetURLs.set(record.url,{url:compiled,text});originalURLs.set(compiled,record.url);
      }
      if(link.setAttribute)link.setAttribute('href',compiled);else link.href=compiled;
      applied++;
    }
    return {applied};
  }
  async function checksum(bytes,signal) {
    if(crypto?.subtle) {
      const hash=await crypto.subtle.digest('SHA-256',bytes);
      return [...new Uint8Array(hash)].map(value=>value.toString(16).padStart(2,'0')).join('');
    }
    return sha256BytesAsync(bytes,{signal});
  }
  async function install(descriptor,bytes,type,expected,signal,onEvent) {
    if(signal?.aborted || disposed)throw signal?.reason || abortError();
    const key=normalize(descriptor.url);if(!key)throw new Error('资源包包含不允许缓存的地址');
    const digest=await checksum(bytes,signal);
    const version=new URL(descriptor.url,origin).searchParams.get('v');
    if(expected && digest!==expected || version && /^[a-f0-9]{12,64}$/.test(version) && !digest.startsWith(version))throw new Error('资源包校验失败，请重试');
    const blob=new Blob([bytes],{type:type || 'application/octet-stream'});
    emit(onEvent,{phase:'decode',url:descriptor.url});await decode(blob,descriptor);
    if(signal?.aborted || disposed)throw signal?.reason || abortError();
    const record={url:key,blob,bytes:blob.size,sha256:digest,verified:true,storage_url:key,
      cache_id:descriptor.cache_id || (digestPattern.test(version || '')?digest:undefined),
      revision:new URL(key,origin).searchParams.get('rv') || descriptor.revision || revision,storedAt:Date.now()};
    try{await store.put(record);}catch{persistent=false;}
    register(record);emit(onEvent,{phase:'ready',record,url:descriptor.url});return record;
  }
  function runShared(key,work,signal,onEvent) {
    if(signal?.aborted || disposed)return Promise.reject(signal?.reason || abortError());
    let entry=shared.get(key);
    if(!entry || entry.controller.signal.aborted) {
      entry={controller:new AbortController(),subscribers:new Map(),last:null};shared.set(key,entry);
      const notify=event=>{entry.last=event;for(const callback of entry.subscribers.values())emit(callback,event);};
      entry.promise=Promise.resolve().then(()=>work(entry.controller.signal,notify)).finally(()=>{if(shared.get(key)===entry)shared.delete(key);});
    }
    const subscription=Symbol();entry.subscribers.set(subscription,onEvent);
    if(entry.last)emit(onEvent,entry.last);
    return new Promise((resolve,reject)=>{
      let done=false;
      const finish=(error,value)=>{
        if(done)return;done=true;signal?.removeEventListener('abort',cancel);entry.subscribers.delete(subscription);
        if(!entry.subscribers.size && shared.get(key)===entry)entry.controller.abort();
        error?reject(error):resolve(value);
      };
      const cancel=()=>finish(signal?.reason || abortError());
      signal?.addEventListener('abort',cancel,{once:true});entry.promise.then(value=>finish(null,value),finish);
    });
  }
  async function request(url,signal) {
    if(!fetchResource)throw new Error('浏览器无法下载资源');
    const controller=new AbortController(),cancel=()=>controller.abort(signal?.reason || abortError());
    signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
    const timer=setTimeout(()=>controller.abort(new DOMException('资源下载超时，请重试','TimeoutError')),timeoutMs);
    const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);};
    try {
      const response=await fetchResource(url,{signal:controller.signal,cache:'no-cache'});
      if(!response.ok) {
        const error=new Error(response.status===409?'资源版本已更新，请重试':'资源下载失败，请重试');error.status=response.status;throw error;
      }
      requestCleanups.set(response,cleanup);
      return response;
    } catch(error) {cleanup();throw error;}
  }
  async function manifestAt(url,signal) {
    return runShared('manifest:'+url,async active=>{
      const response=await request(url,active);try{return await response.json();}finally{requestCleanups.get(response)?.();}
    },signal);
  }
  async function direct(descriptor,signal,onEvent) {
    return runShared('resource:'+normalize(descriptor.url),async(active,notify)=>{
      const old=await readDescriptor(descriptor);if(old)return old;
      const response=await request(descriptor.url,active),reader=new PackReader(response,bytes=>notify({phase:'download',networkBytes:bytes}),active);
      const chunks=[];try{while(await reader.fill()){chunks.push(reader.chunk.subarray(reader.offset));reader.offset=reader.chunk.length;}}finally{await reader.close();requestCleanups.get(response)?.();}
      const blob=new Blob(chunks),bytes=new Uint8Array(await blob.arrayBuffer());
      return install(descriptor,bytes,response.headers?.get?.('Content-Type') || descriptor.type,descriptor.version,active,notify);
    },signal,onEvent);
  }
  async function pack(pack,descriptors,signal,onEvent) {
    return runShared('pack:'+pack.url,async(active,notify)=>{
      const response=await request(pack.url,active),reader=new PackReader(response,bytes=>notify({phase:'download',networkBytes:bytes}),active);
      const installed=[],expected=new Map(descriptors.map(item=>[normalize(item.url),item])),seen=new Set();
      try {
        if(await reader.line()!=='YGORESOURCEPACK1')throw new Error('资源包格式不正确');
        while(true) {
          const entry=JSON.parse(await reader.line());
          if(entry.done===true) {
            if(entry.count!==seen.size || seen.size!==expected.size)throw new Error('资源包条目不完整');
            return installed;
          }
          const key=normalize(entry.url),descriptor=expected.get(key);
          if(!descriptor || seen.has(key) || !Number.isSafeInteger(entry.size) || entry.size<0 || entry.size>32*1024*1024 || !digestPattern.test(entry.sha256 || ''))throw new Error('资源包条目不正确');
          if(descriptor.cache_id && entry.cache_id!==descriptor.cache_id)throw new Error('资源缓存版本不匹配，请重试');
          seen.add(key);const bytes=await reader.exact(entry.size);
          if((await reader.exact(1))[0]!==10)throw new Error('资源包内容边界不正确');
          const old=await readRecord(entry.url);
          const record=old?.sha256===entry.sha256 && (!descriptor.cache_id || old.cache_id===descriptor.cache_id)?old:await install(descriptor,bytes,entry.type,entry.sha256,active,notify);
          installed.push(record);notify({phase:'ready',record,url:entry.url});
        }
      } finally {await reader.close();requestCleanups.get(response)?.();}
    },signal,onEvent);
  }
  async function loadManifest(manifest,{onProgress,signal}={}) {
    if(manifest?.schema!==1 || !Array.isArray(manifest.resources) || !Array.isArray(manifest.packs))throw new Error('资源清单格式不正确');
    configure(manifest);await restore();
    const byURL=new Map();
    for(const item of manifest.resources) {
      const key=normalize(item.url);if(!key)throw new Error('资源清单包含不允许缓存的地址');
      byURL.set(key,{...item,revision:manifest.revision});
    }
    const descriptors=[...byURL.values()],byPack=new Map();
    for(const [key,item] of byURL) {
      if(!byPack.has(item.pack_id))byPack.set(item.pack_id,new Map());
      byPack.get(item.pack_id).set(key,item);
    }
    const completed=new Set(),network=new Map();let readyBytes=0,cacheHits=0,downloadedBytes=0;
    const totalBytes=descriptors.reduce((sum,item)=>sum+Math.max(0,Number(item.bytes)||0),0);
    const progress=(phase,url)=>emit(onProgress,{phase,url,completed:completed.size,total:descriptors.length,readyBytes,totalBytes,
      downloadedBytes,cacheHits,persistent});
    const mark=(record,cached=false)=>{
      if(!record || completed.has(record.url))return;completed.add(record.url);readyBytes+=record.bytes;if(cached)cacheHits++;progress(cached?'cache':'ready',record.url);
    };
    progress('checking');
    for(const item of descriptors) {
      if(signal?.aborted)throw signal.reason || abortError();
      const old=await readDescriptor(item);if(old)mark(register({...old,revision}),true);
    }
    const batchController=new AbortController(),cancelBatch=()=>batchController.abort(signal.reason || abortError());
    signal?.addEventListener('abort',cancelBatch,{once:true});if(signal?.aborted)cancelBatch();
    const jobSignal=batchController.signal;
    const jobs=[],packed=new Set();
    const trackBytes=(key,value)=>{downloadedBytes+=value-(network.get(key) || 0);network.set(key,value);};
    for(const bundle of manifest.packs) {
      const selected=new Map(byPack.get(bundle.id));
      for(const url of bundle.resource_urls || []) {
        const key=normalize(url);packed.add(key);
        if(byURL.has(key))selected.set(key,byURL.get(key));
      }
      const items=[...selected.values()];
      if(!items.length)throw new Error('资源包缺少条目清单');
      if(items.every(item=>completed.has(normalize(item.url))))continue;
      jobs.push(async()=>{
        const installed=await pack(bundle,items,jobSignal,event=>{
          if(event.networkBytes!==undefined)trackBytes(bundle.url,event.networkBytes);
          if(event.record)mark(event.record);else progress(event.phase,event.url);
        });installed.forEach(record=>mark(record));
      });
    }
    for(const item of descriptors)if(!completed.has(normalize(item.url)) && !item.pack_id && !packed.has(normalize(item.url)))jobs.push(async()=>{
      const record=await direct(item,jobSignal,event=>{if(event.networkBytes!==undefined)trackBytes(item.url,event.networkBytes);if(event.record)mark(event.record);else progress(event.phase,event.url);});mark(record);
    });
    let next=0;
    try {
      await Promise.all(Array.from({length:Math.min(Math.max(1,concurrency),jobs.length)},async()=>{while(next<jobs.length){const job=jobs[next++];await job();}}));
    } catch(error) {batchController.abort(error);throw error;}
    finally {signal?.removeEventListener('abort',cancelBatch);}
    if(completed.size!==descriptors.length)throw new Error('资源尚未加载完整');
    progress('complete');return {completed:completed.size,total:descriptors.length,cacheHits,persistent,revision};
  }
  async function warmCommon(options={},extra={}) {
    if(Array.isArray(options.resources))return loadManifest(options,extra);
    configure(options);
    const query=new URLSearchParams({locale,style});let manifest;
    try{manifest=await manifestAt('/api/resources/preload?'+query,options.signal);}
    catch(error){if(error.status===404)return {unsupported:true};throw error;}
    return loadManifest(manifest,options);
  }
  async function ensureCards(codes,options={}) {
    configure(options);
    const unique=[...new Set((codes || []).map(Number).filter(code=>Number.isSafeInteger(code)&&code>0&&code<=9999999999))];
    const width=options.width ?? 352;if(![352,704].includes(Number(width)))throw new Error('卡图尺寸不正确');
    if(!unique.length)return {completed:0,total:0,cacheHits:0,persistent,revision};
    const parts=[];
    for(let i=0;i<unique.length;i+=128) {
      const query=new URLSearchParams({codes:unique.slice(i,i+128).join(','),locale,style,width:String(width)});
      parts.push(await manifestAt('/api/resources/cards?'+query,options.signal));
    }
    const first=parts[0];
    if(parts.some(part=>part.revision!==first.revision))throw new Error('资源版本已更新，请重试');
    return loadManifest({...first,resources:parts.flatMap(part=>part.resources),packs:parts.flatMap(part=>part.packs)},options);
  }
  async function fetchCachedResource(url,options={}) {
    const source=originalURL(typeof url==='string'?url:url?.url),key=normalize(source),method=(options.method || 'GET').toUpperCase();
    const query=key?new URL(key,origin).searchParams:null;
    const versioned=query && (/^[a-f0-9]{12,64}$/.test(query.get('v') || '') || digestPattern.test(query.get('rv') || ''));
    if(!key || !versioned || !['GET','HEAD'].includes(method))return fetchResource(url,options);
    if(options.signal?.aborted || disposed)throw options.signal?.reason || abortError();
    const requestedHeaders=new Headers(options.headers || {});
    let record=await readRecord(key);
    if(!record && (method==='HEAD' || requestedHeaders.has('Range')))return fetchResource(source,options);
    if(!record)record=await direct({url:key,version:digestPattern.test(query.get('v') || '')?query.get('v'):undefined},options.signal);
    const headers=new Headers({'Content-Type':record.blob.type || 'application/octet-stream','Content-Length':String(record.bytes),
      'Cache-Control':'public, max-age=31536000, immutable','ETag':`W/"${record.sha256}"`,'Accept-Ranges':'bytes'});
    let body=record.blob,status=200;
    const range=requestedHeaders.get('Range');
    if(method==='GET' && range && !requestedHeaders.has('If-Range')) {
      const match=/^bytes=(\d*)-(\d*)$/.exec(range);
      if(match && (match[1] || match[2])) {
        const start=match[1]?Number(match[1]):Math.max(0,record.bytes-Number(match[2]));
        const end=match[1]?(match[2]?Math.min(record.bytes-1,Number(match[2])):record.bytes-1):record.bytes-1;
        if(start<record.bytes && end>=start) {
          status=206;body=record.blob.slice(start,end+1,record.blob.type);
          headers.set('Content-Length',String(body.size));headers.set('Content-Range',`bytes ${start}-${end}/${record.bytes}`);
        } else {status=416;body=null;headers.set('Content-Length','0');headers.set('Content-Range',`bytes */${record.bytes}`);}
      }
    }
    return new Response(method==='HEAD'?null:body,{status,headers});
  }
  return {warmCommon,ensureCards,loadManifest,restore,loadCached:restore,configure,resourceURL,originalURL,applyStylesheets,
    fetchCachedResource,fetchResource:fetchCachedResource,
    hasResource:async url=>!!await readRecord(url),cachedBlob:async url=>(await readRecord(url))?.blob || null,
    requestPersistence:async()=>{try{return !!await globalThis.navigator?.storage?.persist?.();}catch{return false;}},
    dispose(){disposed=true;for(const entry of shared.values())entry.controller.abort();for(const url of objectURLs.values())revokeObjectURL(url);for(const url of retiredObjectURLs)revokeObjectURL(url);for(const item of stylesheetURLs.values())revokeObjectURL(item.url);objectURLs.clear();retiredObjectURLs.clear();originalURLs.clear();stylesheetURLs.clear();records.clear();identities.clear();aliases.clear();normalizedURLs.clear();},
    get persistent(){return persistent;}};
}
