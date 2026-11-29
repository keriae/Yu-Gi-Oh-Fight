import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {findChromium} from './helpers/chromium-layout.mjs';

const delay=milliseconds=>new Promise(resolve=>{setTimeout(resolve,milliseconds).unref();});
async function measuredDOM(fixture) {
  const browser=findChromium(),profile=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-resource-image-browser-'));
  const child=spawn(browser,['--headless=new','--disable-gpu','--disable-extensions','--disable-background-networking','--no-first-run','--no-default-browser-check',
    '--allow-file-access-from-files','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{detached:process.platform!=='win32',stdio:'ignore'});
  let socket,startupError,exited=false,nextId=0;const pending=new Map(),deadline=Date.now()+25000;
  child.once('error',error=>{startupError=error;});const closed=new Promise(resolve=>child.once('close',()=>{exited=true;resolve();}));
  const check=()=>{if(Date.now()>deadline)throw new Error('Resource image browser test exceeded its deadline');};
  try {
    const portFile=path.join(profile,'DevToolsActivePort');
    while(!fs.existsSync(portFile)){check();if(startupError)throw startupError;if(exited)throw new Error('Owned Chromium exited');await delay(25);}
    const port=Number(fs.readFileSync(portFile,'utf8').split('\n')[0]),pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    socket=new WebSocket(pages.find(page=>page.type==='page').webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',()=>reject(new Error('Resource image debugger failed')),{once:true});});
    socket.addEventListener('message',event=>{const value=JSON.parse(event.data),request=pending.get(value.id);if(!request)return;pending.delete(value.id);clearTimeout(request.timer);value.error?request.reject(new Error(value.error.message)):request.resolve(value.result);});
    const call=(method,params={})=>new Promise((resolve,reject)=>{check();const id=++nextId,timer=setTimeout(()=>{pending.delete(id);reject(new Error('Resource image debugger timed out'));},Math.max(1,deadline-Date.now()));pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});
    await call('Page.navigate',{url:pathToFileURL(fixture).href});let result;
    while(!result) {
      check();const value=await call('Runtime.evaluate',{expression:'document.getElementById("resource-image-measure")?.textContent',returnByValue:true});
      if(value.exceptionDetails)throw new Error(value.exceptionDetails.text);result=value.result?.value;if(!result)await delay(25);
    }
    await call('Browser.close');return JSON.parse(result);
  } finally {
    for(const request of pending.values()){clearTimeout(request.timer);request.reject(new Error('Resource image browser closed'));}pending.clear();socket?.close();
    if(!exited && child.pid) {
      try{process.kill(-child.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}
      await Promise.race([closed,delay(500)]);if(!exited)try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}
    }
    await Promise.race([closed,delay(1500)]);fs.rmSync(profile,{recursive:true,force:true});
  }
}

test('real PNG thumbnails remain visible through the full-intent fragment and only the reader upgrades',{timeout:30000},async()=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-resource-images-')),fixture=path.join(temporary,'images.html');
  const preloaderURL=pathToFileURL(fileURLToPath(new URL('../../../clients/web/resource-preloader.js',import.meta.url))).href;
  const resolverURL=pathToFileURL(fileURLToPath(new URL('../../../clients/web/resource-images.js',import.meta.url))).href;
  fs.writeFileSync(fixture,`<!doctype html><html><body><img id="reader"><img id="grid"><script type="module">
  import {createResourcePreloader,sha256Bytes} from ${JSON.stringify(preloaderURL)};
  import {progressiveCardResourceResolver} from ${JSON.stringify(resolverURL)};
  const measurements=[];
  try {
    const revision='a'.repeat(64),origin='http://cards.invalid',thumbURL='/card-image/123?locale=zh-CN&style=OCG_TCG&width=352&rv='+revision,
      fullURL='/card-image/123?locale=zh-CN&style=OCG_TCG&rv='+revision;
    async function bitmap(width,height,color) {
      const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;const context=canvas.getContext('2d');context.fillStyle=color;context.fillRect(0,0,width,height);
      return await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    }
    const small=await bitmap(2,3,'red'),large=await bitmap(4,5,'blue'),smallSHA=sha256Bytes(new Uint8Array(await small.arrayBuffer())),largeSHA=sha256Bytes(new Uint8Array(await large.arrayBuffer()));
    const rows=new Map(),store={all:async()=>[...rows.values()],get:async url=>rows.get(url),put:async row=>rows.set(row.url,row)};
    let release,downloads=0;const barrier=new Promise(resolve=>{release=resolve;});
    const metadata=(url,blob,hash)=>({schema:1,revision,locale:'zh-CN',style:'OCG_TCG',resources:[{url,bytes:blob.size,version:hash,cache_id:hash}],packs:[]});
    const loader=createResourcePreloader({origin,store,crypto:null,fetch:async url=>{
      if(url.startsWith('/api/resources/cards?'))return Response.json(metadata(fullURL,large,largeSHA));
      if(new URL(url,origin).searchParams.get('width')==='352')return new Response(small,{headers:{'Content-Type':'image/png'}});
      downloads++;await barrier;return new Response(large,{headers:{'Content-Type':'image/png'}});
    }});
    await loader.warmCommon(metadata(thumbURL,small,smallSHA));
    const resolver=progressiveCardResourceResolver({preloader:loader,origin,debounceMs:0}),reader=document.querySelector('#reader'),grid=document.querySelector('#grid');
    const placeholder=resolver.resolve(fullURL);reader.src=placeholder;grid.src=resolver.resolve(thumbURL);await reader.decode();await grid.decode();
    const canvas=document.createElement('canvas');canvas.width=2;canvas.height=3;const context=canvas.getContext('2d');context.drawImage(reader,0,0);
    measurements.push({stage:'placeholder',width:reader.naturalWidth,color:[...context.getImageData(0,0,1,1).data],wanted:new URL(resolver.original(placeholder),origin).searchParams.get('width')});
    release();for(let i=0;i<200 && reader.src===placeholder;i++)await new Promise(resolve=>setTimeout(resolve,10));
    await reader.decode();await grid.decode();
    measurements.push({stage:'full',width:reader.naturalWidth,grid:grid.naturalWidth,downloads,persisted:rows.size,marker:reader.src.includes('#ygo-card-full=')});
    resolver.dispose();loader.dispose();
  } catch(error){measurements.push({error:error.stack || error.message});}
  const result=document.createElement('pre');result.id='resource-image-measure';result.textContent=JSON.stringify(measurements);document.body.append(result);
  </script></body></html>`);
  try {
    const measured=await measuredDOM(fixture);
    assert.equal(measured.some(item=>item.error),false,JSON.stringify(measured));assert.equal(measured[0].width,2);assert.deepEqual(measured[0].color,[255,0,0,255]);assert.equal(measured[0].wanted,'704');
    assert.equal(measured[1].width,4);assert.equal(measured[1].grid,2);assert.equal(measured[1].downloads,1);assert.equal(measured[1].persisted,2);assert.equal(measured[1].marker,false);
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});
