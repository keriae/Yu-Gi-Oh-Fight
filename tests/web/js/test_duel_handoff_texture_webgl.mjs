/** Actual GPU pixels and picking after a draw/shuffle slot handoff. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {findChromium} from './helpers/chromium-layout.mjs';
const client=fileURLToPath(new URL('../../../clients/web/',import.meta.url)),delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function runChromium(url,signal) {
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-handoff-gpu-')),
    child=spawn(findChromium(),['--headless=new','--disable-extensions','--disable-background-networking',
      '--no-first-run','--no-default-browser-check','--use-angle=swiftshader','--enable-unsafe-swiftshader',
      '--window-size=1300,1200','--force-device-scale-factor=2',
      '--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${profile}`,
      ...(process.getuid?.()===0?['--no-sandbox']:[]),'about:blank'],
      {detached:process.platform!=='win32',stdio:'ignore'}),pending=new Map(),deadline=Date.now()+35000;
  let socket,startupError,nextId=0,exited=false;
  child.once('error',error=>{startupError=error;});
  const closed=new Promise(resolve=>child.once('close',()=>{exited=true;resolve();}));
  const check=()=>{if(signal.aborted)throw new Error('Handoff GPU test aborted');if(Date.now()>deadline)throw new Error('Handoff GPU test exceeded its deadline');};
  try {
    const portFile=path.join(profile,'DevToolsActivePort');
    while(!fs.existsSync(portFile)) {
      check();if(startupError)throw startupError;if(exited)throw new Error('Owned Chromium exited before opening its debugger');await delay(25);
    }
    const port=Number(fs.readFileSync(portFile,'utf8').split('\n')[0]),
      targets=await(await fetch(`http://127.0.0.1:${port}/json/list`,{signal})).json();
    socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',()=>reject(new Error('Handoff GPU debugger failed')),{once:true});});
    socket.addEventListener('message',event=>{
      const value=JSON.parse(event.data),request=pending.get(value.id);if(!request)return;
      pending.delete(value.id);clearTimeout(request.timer);value.error?request.reject(new Error(value.error.message)):request.resolve(value.result);
    });
    const call=(method,params={})=>new Promise((resolve,reject)=>{
      check();const id=++nextId,timer=setTimeout(()=>{pending.delete(id);reject(new Error('Handoff GPU debugger timed out'));},Math.max(1,deadline-Date.now()));
      pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));
    });
    await call('Page.navigate',{url});
    while(true) {
      const value=await call('Runtime.evaluate',{expression:"document.getElementById('handoff-gpu')?.textContent||''",returnByValue:true});
      if(value.result?.value)return JSON.parse(value.result.value);check();await delay(25);
    }
  } finally {
    for(const request of pending.values()){clearTimeout(request.timer);request.reject(new Error('Handoff GPU browser closed'));}
    pending.clear();socket?.close();
    // The CDP browser remains alive until cleanup. Its live detached leader
    // establishes ownership of this invocation's process group.
    if(!exited&&child.pid) {
      if(process.platform==='win32')child.kill();
      else try{process.kill(-child.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}
      await Promise.race([closed,delay(500)]);
      if(!exited) {
        if(process.platform==='win32')child.kill('SIGKILL');
        else try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}
      }
    }
    if(!await Promise.race([closed.then(()=>true),delay(1500).then(()=>false)]))throw new Error('Owned effect-test Chromium did not close');
    fs.rmSync(profile,{recursive:true,force:true});
  }
}

const fixture=String.raw`<!doctype html><html><body style="margin:0"><div id="field" style="width:1208px;height:1081px"></div><pre id="handoff-gpu"></pre><script type="module">
import * as THREE from '/lib/three/three.module.min.js';
import {mountDuelScene,resolveSceneHit} from '/duel-scene.js';
import {setResourceURLResolver,originalResourceURL} from '/resource-cache.js';
const V=97268402,A=89631139,T=38120068,W=71039903,colors={97268402:[224,40,60],89631139:[40,80,224],38120068:[40,200,80],71039903:[224,160,40]},
  output=document.querySelector('#handoff-gpu'),results=[],errors=[],originalLoad=THREE.TextureLoader.prototype.load,originalAfter=THREE.Scene.prototype.onAfterRender,
  frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
let rendered,clock=1000;
THREE.TextureLoader.prototype.load=function(url,onLoad,onProgress,onError){
  return originalLoad.call(this,url,texture=>{
    const code=Number(/^\/card-image\/(\d+)/.exec(originalResourceURL(url))?.[1]||0);
    if(code)texture.image.handoffCode=code;
    onLoad?.(texture);
  },onProgress,onError);
};
THREE.Scene.prototype.onAfterRender=function(renderer,world,camera){
  originalAfter.call(this,renderer,world,camera);
  const cards=[];world.traverse(object=>{if(object.userData.kind==='card')cards.push(object.userData.record);});
  if(cards.length)rendered={renderer,cards,camera};
};
const check=(value,message)=>{if(!value)throw new Error(message);},hand=codes=>codes.map((code,sequence)=>({code,player:0,location:2,sequence,position:1,name:String(code)})),
  empty={hand:[],monster:[],spell:[],deck:[],extra:[]};
try{
  for(const finalCode of [V,W])for(const cachedBlob of [false,true]){
    const reverse=new Map(),forward=new Map(),blobs=[];
    if(cachedBlob){
      for(const code of [V,A,T,W]){
        const url='/card-image/'+code+'?width=352',blob=URL.createObjectURL(await(await fetch(url)).blob());
        forward.set(url,blob);reverse.set(blob,url);blobs.push(blob);
      }
      setResourceURLResolver(url=>forward.get(url)||url,url=>reverse.get(url)||url);
    }
    const clicked=[],scene=mountDuelScene(document.querySelector('#field'),{playerId:'A',presentationClock:{now:()=>clock},
      antialias:0,onCard:card=>clicked.push(card),onError:error=>errors.push(String(error))});
    const state={id:'handoff-'+finalCode+'-'+cachedBlob,revision:1,status:'playing',turn:2,phase:'主要阶段1',phase_code:4,scene_id:'light-court',
      animations_enabled:true,antialias:0,render_scale:.5,board:{viewer_side:0},events:[],players:[
        {id:'A',lp:8000,zones:{...empty,hand:hand(finalCode===W?[V,A,T]:[T,A,T]),deck:Array.from({length:40},()=>({code:0}))}},
        {id:'B',lp:8000,zones:empty}]};
    try{
      clock=1000;rendered=null;scene.update(state);await scene.ready;
      for(let i=0;i<120&&(!rendered||rendered.cards.some(record=>!record.material.map.image?.handoffCode));i++)await frame();
      check(rendered&&rendered.cards.every(record=>record.material.map.image?.handoffCode),'Initial card faces never loaded');
      const next=structuredClone(state);next.revision=2;const finalCodes=[finalCode,A,T,finalCode===W?V:T];next.players[0].zones.hand=hand(finalCodes);next.players[0].zones.deck.length=39;
      next.prompt={id:'summon-veiler',kind:11,actions:[{id:'summon',kind:'summon',card:next.players[0].zones.hand[0]}]};
      next.events=[{id:1,type:'draw',player:0,count:1,cards:[{code:finalCode}]},{id:2,type:'shuffle_hand',native_message:33,player:0,count:4,cards:next.players[0].zones.hand}];
      scene.update(next);
      for(let i=0;i<100&&scene.pendingPresentationDuration;i++){clock+=100;await frame();}
      check(scene.pendingPresentationDuration===0,'Draw and shuffle did not finish');
      for(let i=0;i<10;i++)await frame();
      const cards=rendered.cards.filter(record=>record.group.visible&&record.zone==='hand').sort((a,b)=>a.card.sequence-b.card.sequence),codes=cards.map(record=>record.card.code);
      check(JSON.stringify(codes)===JSON.stringify(finalCodes),'Final hand logic has wrong identities');
      check(cards.every(record=>record.material.map.image?.handoffCode===record.card.code),'A rendered material still contains the previous slot identity');
      const measured=await new Promise(resolve=>requestAnimationFrame(()=>{
        const record=cards[0],targets=cards.flatMap(record=>[record.face,record.reverse]),ray=new THREE.Raycaster(),camera=scene.camera,
          gl=scene.canvas.getContext('webgl2'),rect=scene.canvas.getBoundingClientRect(),width=gl.drawingBufferWidth,height=gl.drawingBufferHeight;
        rendered.renderer.lastScene?.updateMatrixWorld?.(true);record.face.updateWorldMatrix(true,false);
        for(let y=-.35;y<=.35;y+=.1)for(let x=-.42;x<=.42;x+=.1){
          const point=new THREE.Vector3(x*6.2,y*9.03,0).applyMatrix4(record.face.matrixWorld).project(camera);
          ray.setFromCamera(new THREE.Vector2(point.x,point.y),camera);
          if(resolveSceneHit(ray.intersectObjects(targets,false))?.userData.record!==record)continue;
          const px=Math.floor((point.x+1)*width/2),py=Math.floor((point.y+1)*height/2),pixel=new Uint8Array(4);
          if(px<0||py<0||px>=width||py>=height)continue;
          gl.readPixels(px,py,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
          if(colors[finalCode].some((value,index)=>Math.abs(value-pixel[index])>6))continue;
          const clientX=rect.left+(point.x+1)*rect.width/2,clientY=rect.top+(1-point.y)*rect.height/2;
          scene.canvas.dispatchEvent(new MouseEvent('click',{clientX,clientY,button:0,detail:1}));
          resolve({webgl2:true,devicePixelRatio:window.devicePixelRatio,cachedBlob,finalCode,codes,materialCodes:cards.map(record=>record.material.map.image.handoffCode),clicked:clicked.at(-1)?.code,pixel:Array.from(pixel).slice(0,3),summon:record.actions[0]?.kind});return;
        }
        resolve({error:'No visible current-card pixel could be picked'});
      }));
      check(!measured.error,measured.error);check(measured.clicked===finalCode&&measured.summon==='summon','Actual GPU face and selected operation disagree');results.push(measured);
    }finally{scene.dispose();setResourceURLResolver(null,null);for(const url of blobs)URL.revokeObjectURL(url);}
  }
  check(!errors.length,errors.join('; '));output.textContent=JSON.stringify(results);
}catch(error){output.textContent=JSON.stringify([{error:error.message}]);}
finally{THREE.TextureLoader.prototype.load=originalLoad;THREE.Scene.prototype.onAfterRender=originalAfter;setResourceURLResolver(null,null);}
</script></body></html>`;

test('draw/shuffle handoff draws the current card pixels and picks that card through cached Blob textures',{timeout:45000},async t=>{
  const colors={97268402:'#e0283c',89631139:'#2850e0',38120068:'#28c850',71039903:'#e0a028'},server=http.createServer((request,response)=>{
    const url=new URL(request.url,'http://localhost'),name=url.pathname;
    if(name==='/handoff.html'){response.setHeader('Content-Type','text/html');response.end(fixture);return;}
    const code=/^\/card-image\/(\d+)$/.exec(name)?.[1];
    if(code){response.setHeader('Content-Type','image/svg+xml');response.end('<svg xmlns="http://www.w3.org/2000/svg" width="352" height="512"><rect width="352" height="512" fill="'+colors[code]+'"/></svg>');return;}
    const target=path.resolve(client,'.'+name);
    if(!target.startsWith(client)||!fs.existsSync(target)||!fs.statSync(target).isFile()){response.writeHead(404);response.end();return;}
    response.setHeader('Content-Type',({'.js':'text/javascript','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.webp':'image/webp','.bin':'application/octet-stream','.woff2':'font/woff2'})[path.extname(target)]||'application/octet-stream');
    fs.createReadStream(target).pipe(response);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const results=await runChromium('http://127.0.0.1:'+server.address().port+'/handoff.html',t.signal);
    assert.ok(!results[0]?.error,results[0]?.error);assert.equal(results.length,4);
    for(const result of results){
      assert.equal(result.webgl2,true);assert.equal(result.devicePixelRatio,2);
      assert.ok([97268402,71039903].includes(result.finalCode));
      const previousCode=result.finalCode===71039903?97268402:38120068,
        color=result.finalCode===71039903?[224,160,40]:[224,40,60];
      assert.deepEqual(result.codes,[result.finalCode,89631139,38120068,previousCode]);
      assert.deepEqual(result.materialCodes,result.codes);assert.equal(result.clicked,result.finalCode);
      assert.equal(result.summon,'summon');assert.ok(result.pixel.every((value,index)=>Math.abs(value-color[index])<=6));
    }
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
