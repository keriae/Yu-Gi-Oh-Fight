import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {findChromium} from './helpers/chromium-layout.mjs';

const root=fileURLToPath(new URL('../../../',import.meta.url)),delay=milliseconds=>new Promise(resolve=>{setTimeout(resolve,milliseconds).unref();});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

test('ordinary HTTP restores IndexedDB images and fonts across reloads and releases without another pack',{timeout:35000},async t=>{
  const browser=findChromium();
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-resource-browser-')),profile=path.join(temporary,'browser');
  const image=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"><rect width="2" height="3" fill="red"/></svg>');
  const fontDirectory=path.join(root,'clients/web/assets/ui-font-subsets'),fontName=fs.readdirSync(fontDirectory).find(name=>name.startsWith('ui-body-regular-ui-')&&name.endsWith('.woff2'));
  assert.ok(fontName,'the shipped UI font subset exists');
  const font=fs.readFileSync(path.join(fontDirectory,fontName)),revision='a'.repeat(64);
  const imageURL=`/card-image/123?locale=zh-CN&style=OCG_TCG&width=352&rv=${revision}`,contentImageURL='/card-image/123?locale=zh-CN&style=OCG_TCG&width=352&v='+sha(image),fontURL='/assets/probe.woff2?v='+sha(font);
  const css=Buffer.from(`@font-face{font-family:CachedProbe;src:url("${fontURL}")}#picture{width:23px}#picture[data-ready]{background-image:url("${contentImageURL}")}#caption{font-family:CachedProbe}`),cssURL='/test.css?v='+sha(css);
  const frameURL='/assets/nested/frame.svg?v='+sha(image);
  const items=[{url:imageURL,bytes:image,type:'image/svg+xml',decode:'image'},{url:fontURL,bytes:font,type:'font/woff2'},{url:cssURL,bytes:css,type:'text/css'},{url:frameURL,bytes:image,type:'image/svg+xml',decode:'image'}];
  const metadata={schema:1,revision,locale:'zh-CN',style:'OCG_TCG',resources:items.map(item=>({url:item.url,bytes:item.bytes.length,version:sha(item.bytes),cache_id:item.url===imageURL?'c'.repeat(64):sha(item.bytes),decode:item.decode,pack_id:'pack'})),
    packs:[{id:'pack',url:'/api/resources/pack',resource_urls:items.map(item=>item.url)}]};
  const pieces=[Buffer.from('YGORESOURCEPACK1\n')];
  for(const item of items)pieces.push(Buffer.from(JSON.stringify({url:item.url,type:item.type,size:item.bytes.length,sha256:sha(item.bytes),cache_id:item.url===imageURL?'c'.repeat(64):sha(item.bytes)})+'\n'),item.bytes,Buffer.from('\n'));
  pieces.push(Buffer.from(JSON.stringify({done:true,count:items.length})+'\n'));const pack=gzipSync(Buffer.concat(pieces));
  let packRequests=0,imageRequests=0;
  const server=http.createServer((request,response)=>{
    const pathname=new URL(request.url,'http://local.invalid').pathname;
    response.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; img-src 'self' blob:; style-src 'self' 'unsafe-inline' blob:; font-src 'self' blob:; connect-src 'self' blob:");
    if(pathname==='/resource-preloader.js'){response.setHeader('Content-Type','application/javascript');response.end(fs.readFileSync(path.join(root,'clients/web/resource-preloader.js')));return;}
    if(pathname==='/api/resources/pack'){packRequests++;response.setHeader('Content-Encoding','gzip');response.end(pack);return;}
    if(pathname==='/test.css'){response.setHeader('Content-Type','text/css');response.end(css);return;}
    if(pathname==='/assets/probe.woff2'){response.setHeader('Content-Type','font/woff2');response.end(font);return;}
    if(pathname==='/card-image/123' || pathname==='/assets/nested/frame.svg'){imageRequests++;response.setHeader('Content-Type','image/svg+xml');response.end(image);return;}
    const page=Number(new URL(request.url,'http://local.invalid').searchParams.get('page')),activeRevision=page<2?revision:'b'.repeat(64),activeImageURL=imageURL.replace(revision,activeRevision);
    const activeMetadata={...metadata,revision:activeRevision,resources:metadata.resources.map(item=>item.url===imageURL?{...item,url:activeImageURL}:item),
      packs:[{...metadata.packs[0],resource_urls:metadata.packs[0].resource_urls.map(url=>url===imageURL?activeImageURL:url)}]};
    response.setHeader('Content-Type','text/html');response.end(`<!doctype html><html><head><link rel="stylesheet" href="${cssURL}"></head><body><img id="picture"><img id="frame"><span id="caption">游戏</span><script type="module">
    import {createResourcePreloader} from '/resource-preloader.js';
    try {
      const loader=createResourcePreloader(),restored=await loader.restore({revision:${JSON.stringify(activeRevision)}}),events=[];
      const result=await loader.warmCommon(${JSON.stringify(activeMetadata)},{onProgress:event=>events.push(event)});
      await loader.applyStylesheets(document);
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const picture=document.querySelector('#picture');picture.dataset.ready='true';picture.src=loader.resourceURL(${JSON.stringify(activeImageURL)});await picture.decode();
      const offline=createResourcePreloader({fetch:async()=>{throw new Error('public media must remain available offline');}});
      await offline.restore({revision:${JSON.stringify(activeRevision)}});await offline.warmCommon(${JSON.stringify(activeMetadata)});
      const frameSource='/assets/nested/frame.svg?rv='+${JSON.stringify(activeRevision)},frame=document.querySelector('#frame');
      frame.src=offline.resourceURL(frameSource);await frame.decode();
      const offlineBytes=(await (await offline.fetchCachedResource(frameSource)).arrayBuffer()).byteLength;
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      window.result={page:Number(new URL(location.href).searchParams.get('page')),secure:isSecureContext,subtle:!!globalThis.crypto?.subtle,restored:restored.count,persistent:result.persistent,
        completed:result.completed,cacheHits:result.cacheHits,downloaded:events.at(-1).downloadedBytes,image:picture.naturalWidth,
        frame:frame.naturalWidth,offlineBytes,width:getComputedStyle(picture).width,background:getComputedStyle(picture).backgroundImage,stylesheet:document.querySelector('link').href};
    } catch(error){window.result={error:error.stack || error.message};}
    </script></body></html>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const pageURL=`http://resource-cache-test.invalid:${server.address().port}/`,child=spawn(browser,['--headless=new','--disable-gpu','--disable-extensions','--disable-background-networking',
    '--no-first-run','--no-default-browser-check','--no-proxy-server','--host-resolver-rules=MAP resource-cache-test.invalid 127.0.0.1',
    '--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{detached:process.platform!=='win32',stdio:'ignore'});
  let socket,startupError,exited=false,nextId=0;const pending=new Map(),deadline=Date.now()+30000;
  child.once('error',error=>{startupError=error;});
  const closed=new Promise(resolve=>child.once('close',()=>{exited=true;resolve();}));
  const check=()=>{if(t.signal.aborted || Date.now()>deadline)throw new Error('Resource browser test exceeded its deadline');};
  try {
    const portFile=path.join(profile,'DevToolsActivePort');
    while(!fs.existsSync(portFile)){check();if(startupError)throw startupError;if(exited)throw new Error('Owned Chromium exited before opening its debugger');await delay(25);}
    const port=Number(fs.readFileSync(portFile,'utf8').split('\n')[0]),targets=await(await fetch(`http://127.0.0.1:${port}/json/list`,{signal:t.signal})).json();
    socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',()=>reject(new Error('Resource browser debugger failed')),{once:true});});
    socket.addEventListener('message',event=>{const message=JSON.parse(event.data),request=pending.get(message.id);if(!request)return;pending.delete(message.id);clearTimeout(request.timer);message.error?request.reject(new Error(message.error.message)):request.resolve(message.result);});
    const call=(method,params={})=>new Promise((resolve,reject)=>{check();const id=++nextId,timer=setTimeout(()=>{pending.delete(id);reject(new Error('Resource browser debugger timed out'));},Math.max(1,deadline-Date.now()));pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});
    const evaluate=async expression=>{const value=await call('Runtime.evaluate',{expression,returnByValue:true});if(value.exceptionDetails)throw new Error(value.exceptionDetails.text);return value.result?.value;};
    for(let page=0;page<4;page++) {
      await call('Page.navigate',{url:pageURL+'?page='+page});let result;
      while(!(result=await evaluate('window.result')) || result.page!==page){check();await delay(25);}
      assert.equal(result.error,undefined,JSON.stringify(result));assert.equal(result.secure,false);assert.equal(result.subtle,false);
      assert.equal(result.persistent,true);assert.equal(result.completed,4);assert.equal(result.image,2);assert.equal(result.frame,2);assert.equal(result.offlineBytes,image.length);assert.equal(result.width,'23px');
      assert.match(result.background,/blob:/);assert.match(result.stylesheet,/^blob:/);
      if(page){assert.equal(result.restored,page===3?5:4);assert.equal(result.cacheHits,4);assert.equal(result.downloaded,0);}
      else {assert.equal(result.restored,0);assert.ok(result.downloaded>0);}
    }
    assert.equal(packRequests,1);assert.equal(imageRequests,0);
    await call('Browser.close');
  } finally {
    for(const request of pending.values()){clearTimeout(request.timer);request.reject(new Error('Resource test browser closed'));}pending.clear();socket?.close();
    if(!exited && child.pid) {
      try{process.kill(-child.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}
      await Promise.race([closed,delay(500)]);
      if(!exited)try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}
    }
    await Promise.race([closed,delay(1500)]);await new Promise(resolve=>server.close(resolve));
    fs.rmSync(temporary,{recursive:true,force:true});
  }
});
