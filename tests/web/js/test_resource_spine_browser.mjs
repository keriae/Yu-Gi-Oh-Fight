import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {deflateSync,gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {findChromium} from './helpers/chromium-layout.mjs';

const client=fileURLToPath(new URL('../../../clients/web/',import.meta.url)),sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const delay=milliseconds=>new Promise(resolve=>{setTimeout(resolve,milliseconds).unref();});
function greenPNG() {
  const checksum=bytes=>{let crc=0xffffffff;for(const byte of bytes){crc^=byte;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;};
  const chunk=(name,bytes)=>{const data=Buffer.concat([Buffer.from(name),bytes]),result=Buffer.alloc(bytes.length+12);result.writeUInt32BE(bytes.length);data.copy(result,4);result.writeUInt32BE(checksum(data),result.length-4);return result;};
  const header=Buffer.alloc(13);header.writeUInt32BE(32);header.writeUInt32BE(32,4);header[8]=8;header[9]=6;
  const pixels=Buffer.alloc(32*(32*4+1));for(let y=0;y<32;y++)for(let x=0;x<32;x++){const offset=y*(32*4+1)+1+x*4;pixels[offset+1]=255;pixels[offset+3]=255;}
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
}
async function pageResult(url,signal) {
  const browser=findChromium(),profile=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-cached-spine-'));
  const child=spawn(browser,['--headless=new','--disable-extensions','--disable-background-networking','--no-first-run','--no-default-browser-check',
    '--use-angle=swiftshader','--enable-unsafe-swiftshader','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{detached:process.platform!=='win32',stdio:'ignore'});
  let socket,startupError,exited=false,nextId=0;const pending=new Map(),deadline=Date.now()+25000;
  child.once('error',error=>{startupError=error;});const closed=new Promise(resolve=>child.once('close',()=>{exited=true;resolve();}));
  const check=()=>{if(signal.aborted || Date.now()>deadline)throw new Error('Cached Spine browser exceeded its deadline');};
  try {
    const portFile=path.join(profile,'DevToolsActivePort');
    while(!fs.existsSync(portFile)){check();if(startupError)throw startupError;if(exited)throw new Error('Owned Chromium exited');await delay(25);}
    const port=Number(fs.readFileSync(portFile,'utf8').split('\n')[0]),pages=await(await fetch(`http://127.0.0.1:${port}/json/list`,{signal})).json();
    socket=new WebSocket(pages.find(page=>page.type==='page').webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',()=>reject(new Error('Cached Spine debugger failed')),{once:true});});
    socket.addEventListener('message',event=>{const value=JSON.parse(event.data),request=pending.get(value.id);if(!request)return;pending.delete(value.id);clearTimeout(request.timer);value.error?request.reject(new Error(value.error.message)):request.resolve(value.result);});
    const call=(method,params={})=>new Promise((resolve,reject)=>{check();const id=++nextId,timer=setTimeout(()=>{pending.delete(id);reject(new Error('Cached Spine debugger timed out'));},Math.max(1,deadline-Date.now()));pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});
    await call('Page.navigate',{url});let result;
    while(!result){check();const value=await call('Runtime.evaluate',{expression:'window.result',returnByValue:true});if(value.exceptionDetails)throw new Error(value.exceptionDetails.text);result=value.result?.value;if(!result)await delay(25);}
    await call('Browser.close');return result;
  } finally {
    for(const request of pending.values()){clearTimeout(request.timer);request.reject(new Error('Cached Spine browser closed'));}pending.clear();socket?.close();
    if(!exited && child.pid){try{process.kill(-child.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}await Promise.race([closed,delay(500)]);if(!exited)try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}}
    await Promise.race([closed,delay(1500)]);fs.rmSync(profile,{recursive:true,force:true});
  }
}

test('real Spine renders Unicode and shipped Blue-Eyes assets from blobs when HTTP resources fail',{timeout:30000},async t=>{
  findChromium();
  const revision='a'.repeat(64),miniSkeleton='/assets/spine-fixture/骨骼.json',miniAtlas='/assets/spine-fixture/牌面.atlas',miniTexture='/assets/spine-fixture/纹理 青眼.png';
  const skeleton={skeleton:{spine:'4.2.20',x:-32,y:-32,width:64,height:64},bones:[{name:'根节点'}],slots:[{name:'卡槽',bone:'根节点',attachment:'卡面'}],
    skins:[{name:'default',attachments:{'卡槽':{'卡面':{type:'region',path:'卡面',width:64,height:64}}}}],
    animations:{idle:{bones:{'根节点':{scale:[{x:1,y:1},{time:1,x:1,y:1}]}}}}};
  const entries=[{path:miniSkeleton,type:'application/json',bytes:Buffer.from(JSON.stringify(skeleton))},
    {path:miniAtlas,type:'text/plain',bytes:Buffer.from('纹理 青眼.png\nsize:32,32\nformat:RGBA8888\nfilter:Nearest,Nearest\nrepeat:none\npma:true\n卡面\nbounds:0,0,32,32\n')},
    {path:miniTexture,type:'image/png',bytes:greenPNG()}];
  for(const [name,type] of [['P3801.json','application/json'],['P3801.atlas','text/plain'],['P3801.png','image/png']])entries.push({path:'/assets/mac-cutins/89631139/'+name,type,bytes:fs.readFileSync(path.join(client,'assets/mac-cutins/89631139',name))});
  const resources=entries.map(entry=>({url:encodeURI(entry.path)+'?v='+sha(entry.bytes),version:sha(entry.bytes),cache_id:sha(entry.bytes),bytes:entry.bytes.length,decode:entry.type.startsWith('image/')?'image':'none',pack_id:'spine-fixture'}));
  const metadata={schema:1,revision,locale:'zh-CN',style:'OCG_TCG',resources,packs:[{id:'spine-fixture',url:'/api/spine-fixture/pack',resource_urls:resources.map(item=>item.url)}]};
  const pieces=[Buffer.from('YGORESOURCEPACK1\n')];for(let i=0;i<entries.length;i++)pieces.push(Buffer.from(JSON.stringify({url:resources[i].url,type:entries[i].type,size:entries[i].bytes.length,sha256:resources[i].version,cache_id:resources[i].cache_id})+'\n'),entries[i].bytes,Buffer.from('\n'));
  pieces.push(Buffer.from(JSON.stringify({done:true,count:entries.length})+'\n'));const payload=gzipSync(Buffer.concat(pieces));
  const assets=Object.fromEntries(resources.map(item=>[new URL(item.url,'http://localhost').pathname,item.version]));
  let resourceHTTP=0,packHTTP=0;
  const files=new Set(['/resource-preloader.js','/resource-spine.js','/resource-cache.js','/lib/spine/spine-player.mjs','/lib/spine/spine-player.css']);
  const server=http.createServer((request,response)=>{
    const pathname=new URL(request.url,'http://localhost').pathname;
    response.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self' blob:");
    if(pathname.startsWith('/assets/')){resourceHTTP++;response.writeHead(403);response.end('Resource HTTP is forbidden');return;}
    if(pathname==='/api/spine-fixture/pack'){packHTTP++;response.setHeader('Content-Encoding','gzip');response.end(payload);return;}
    if(files.has(pathname)){response.setHeader('Content-Type',pathname.endsWith('.css')?'text/css':'application/javascript');response.end(fs.readFileSync(path.join(client,pathname.slice(1))));return;}
    response.setHeader('Content-Type','text/html; charset=utf-8');response.end(`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/lib/spine/spine-player.css"><style>.player{width:320px;height:320px;display:inline-block}</style></head><body><div id="mini" class="player"></div><div id="blue" class="player"></div><script type="module">
      import * as spine from '/lib/spine/spine-player.mjs';
      import {createResourcePreloader} from '/resource-preloader.js';
      import {configureResourceCache,setResourceURLResolver} from '/resource-cache.js';
      import {createCachedSpineDownloader} from '/resource-spine.js';
      try {
        const loader=createResourcePreloader();await loader.warmCommon(${JSON.stringify(metadata)});
        configureResourceCache({revision:${JSON.stringify(revision)},assets:${JSON.stringify(assets)}});
        setResourceURLResolver(url=>loader.resourceURL(url),url=>loader.originalURL(url));
        const nativeFetch=fetch.bind(globalThis);let blockedFetches=0,blobFetches=0;
        globalThis.fetch=(input,options)=>{const url=typeof input==='string'?input:input.url;if(url.startsWith('blob:')){blobFetches++;return nativeFetch(input,options);}blockedFetches++;return Promise.reject(new Error('No resource HTTP after preload'));};
        const players=[];
        async function render(id,skeleton,atlas,animation,viewport,unicode) {
          return new Promise((resolve,reject)=>{
            const player=new spine.SpinePlayer(document.getElementById(id),{skeleton,atlas,animation,animations:[animation],downloader:createCachedSpineDownloader(spine),
              alpha:true,premultipliedAlpha:true,preserveDrawingBuffer:true,mipmaps:false,backgroundColor:'00000000',showControls:false,showLoading:false,interactive:false,viewport,
              success(instance){queueMicrotask(()=>{try{
                instance.stopRendering();instance.pause();instance.setAnimation(animation,true);instance.animationState.getCurrent(0).trackTime=.7;
                instance.animationState.apply(instance.skeleton);instance.skeleton.updateWorldTransform(2);instance.drawFrame(false);
                const gl=instance.context.gl,bytes=new Uint8Array(instance.canvas.width*instance.canvas.height*4);gl.readPixels(0,0,instance.canvas.width,instance.canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
                let opaque=0,green=0;for(let i=0;i<bytes.length;i+=4){if(bytes[i+3]>0)opaque++;if(bytes[i+1]>200&&bytes[i]<30&&bytes[i+2]<30)green++;}
                players.push(instance);resolve({id,opaque,green,error:gl.getError(),unicode:unicode?!!instance.skeleton.data.findBone('根节点'):true});
              }catch(error){reject(error);}});},error(instance,message){reject(new Error(String(message || instance)));}});
          });
        }
        const mini=await render('mini',${JSON.stringify(miniSkeleton)},${JSON.stringify(miniAtlas)},'idle',{x:-48,y:-48,width:96,height:96,padLeft:0,padRight:0,padTop:0,padBottom:0},true);
        const blue=await render('blue','/assets/mac-cutins/89631139/P3801.json','/assets/mac-cutins/89631139/P3801.atlas','animation_kde',{x:-1100,y:-1400,width:2200,height:2800,padLeft:0,padRight:0,padTop:0,padBottom:0});
        window.result={host:location.hostname,mini,blue,blockedFetches,blobFetches};for(const player of players)player.dispose();loader.dispose();
      }catch(error){window.result={error:error.stack || error.message};}
    </script></body></html>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const result=await pageResult(`http://localhost:${server.address().port}/`,t.signal);assert.equal(result.error,undefined,JSON.stringify(result));
    assert.equal(result.host,'localhost');assert.equal(result.mini.unicode,true);assert.equal(result.mini.error,0);assert.ok(result.mini.green>1000,JSON.stringify(result.mini));
    assert.equal(result.blue.error,0);assert.ok(result.blue.opaque>1000,JSON.stringify(result.blue));
    assert.equal(result.blockedFetches,0);assert.equal(result.blobFetches,4);assert.equal(resourceHTTP,0);assert.equal(packHTTP,1);
  } finally {await new Promise(resolve=>server.close(resolve));}
});
