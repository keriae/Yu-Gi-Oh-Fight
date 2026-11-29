import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const target=process.argv[2]?pathToFileURL(process.argv[2]):new URL('../../clients/web/resource-preloader.js',import.meta.url);
const {createResourcePreloader,sha256Bytes}=await import(target);
const revision='a'.repeat(64),bytes=new Uint8Array([17]),digest=createHash('sha256').update(bytes).digest('hex'),count=2622;
const resources=Array.from({length:count},(_,i)=>({url:`/card-image/${i+1}?locale=zh-CN&rv=${revision}&style=OCG_TCG&width=352`,bytes:1,pack_id:'pack-'+Math.floor(i/24),decode:'none'}));
const packs=Array.from({length:Math.ceil(count/24)},(_,i)=>({id:'pack-'+i,url:'/api/resources/pack?pack='+i,resource_urls:resources.slice(i*24,i*24+24).map(x=>x.url)}));
const manifest={schema:1,revision,resources,packs};
const stored=resources.map(item=>({...item,blob:new Blob([bytes]),bytes:1,sha256:digest,verified:true,revision}));
const pieces=packs.map(pack=>{
 const parts=['YGORESOURCEPACK1\n'];for(const url of pack.resource_urls)parts.push(JSON.stringify({url,type:'image/webp',size:1,sha256:digest})+'\n',Buffer.from(bytes),'\n');parts.push(JSON.stringify({done:true,count:pack.resource_urls.length})+'\n');return Buffer.concat(parts.map(x=>typeof x==='string'?Buffer.from(x):x));
});
// CPU-only workload: 2,622 cached resources / 110 packs. Storage and decode are
// stubbed, so this isolates URL processing and parsing from disk/network/GPU.
const samples=[];
for(let run=0;run<6;run++){
 const cache=new Map(stored.map(x=>[x.url,x]));let id=0;
 const loader=createResourcePreloader({origin:'http://game.invalid',store:{all:async()=>[...cache.values()],get:async key=>cache.get(key),put:async item=>cache.set(item.url,item)},decode:async()=>{},crypto:null,createObjectURL:()=>`blob:bench/${++id}`,revokeObjectURL:()=>{}});
 await loader.restore({revision});const start=performance.now();await loader.warmCommon(manifest);const warm=performance.now()-start;
 const c=performance.now();for(let i=0;i<20;i++)loader.configure({revision});const configure=performance.now()-c;
 const r=performance.now();for(let frame=0;frame<60;frame++)for(let i=0;i<120;i++)loader.resourceURL(resources[i].url);const lookup=performance.now()-r;
 loader.dispose();cache.clear();id=0;
 const cold=createResourcePreloader({origin:'http://game.invalid',store:{all:async()=>[],get:async key=>cache.get(key),put:async item=>cache.set(item.url,item)},fetch:async url=>new Response(pieces[Number(new URL(url,'http://game.invalid').searchParams.get('pack'))]),decode:async()=>{},crypto:null,createObjectURL:()=>`blob:bench/${++id}`,revokeObjectURL:()=>{}});
 const p=performance.now();await cold.warmCommon(manifest);const pack=performance.now()-p;cold.dispose();
 samples.push({warm,configure,lookup,pack});
}
const output={};for(const key of ['warm','configure','lookup','pack'])output[key]=samples.slice(1).map(x=>x[key]).sort((a,b)=>a-b)[2];
const large=new Uint8Array(8*1024*1024);
const h=performance.now();sha256Bytes(large);output.hash8MiB=performance.now()-h;
console.log(JSON.stringify({workload:{resources:count,packs:packs.length,configureCalls:20,lookups:60*120},medianMilliseconds:output,samples},null,2));
