/** HINT_CARD's original MessageCard slide on the actual GPU and duel canvas. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {findChromium} from './helpers/chromium-layout.mjs';

const client=fileURLToPath(new URL('../../../clients/web/',import.meta.url)),
  delay=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));

async function runChromium(url,signal) {
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-effect-applied-gpu-')),
    child=spawn(findChromium(),['--headless=new','--disable-extensions','--disable-background-networking',
      '--no-first-run','--no-default-browser-check','--use-angle=swiftshader','--enable-unsafe-swiftshader',
      '--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',`--user-data-dir=${profile}`,
      ...(process.getuid?.()===0?['--no-sandbox']:[]),'about:blank'],
      {detached:process.platform!=='win32',stdio:'ignore'}),pending=new Map(),deadline=Date.now()+25000;
  let socket,startupError,nextId=0,exited=false;
  child.once('error',error=>{startupError=error;});
  const closed=new Promise(resolve=>child.once('close',()=>{exited=true;resolve();}));
  const check=()=>{if(signal.aborted)throw new Error('Effect GPU test aborted');if(Date.now()>deadline)throw new Error('Effect GPU test exceeded its deadline');};
  try {
    const portFile=path.join(profile,'DevToolsActivePort');
    while(!fs.existsSync(portFile)) {
      check();if(startupError)throw startupError;if(exited)throw new Error('Owned Chromium exited before opening its debugger');await delay(25);
    }
    const port=Number(fs.readFileSync(portFile,'utf8').split('\n')[0]),
      targets=await(await fetch(`http://127.0.0.1:${port}/json/list`,{signal})).json();
    socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',()=>reject(new Error('Effect GPU debugger failed')),{once:true});});
    socket.addEventListener('message',event=>{
      const value=JSON.parse(event.data),request=pending.get(value.id);if(!request)return;
      pending.delete(value.id);clearTimeout(request.timer);value.error?request.reject(new Error(value.error.message)):request.resolve(value.result);
    });
    const call=(method,params={})=>new Promise((resolve,reject)=>{
      check();const id=++nextId,timer=setTimeout(()=>{pending.delete(id);reject(new Error('Effect GPU debugger timed out'));},Math.max(1,deadline-Date.now()));
      pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));
    });
    await call('Page.navigate',{url});
    while(true) {
      const value=await call('Runtime.evaluate',{expression:"document.getElementById('effect-gpu')?.textContent||''",returnByValue:true});
      if(value.result?.value)return JSON.parse(value.result.value);check();await delay(25);
    }
  } finally {
    for(const request of pending.values()){clearTimeout(request.timer);request.reject(new Error('Effect GPU browser closed'));}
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

const fixture=String.raw`<!doctype html><html><body style="margin:0;background:white"><div id="field" style="width:640px;height:360px"></div><pre id="effect-gpu"></pre><script type="module">
import * as THREE from '/lib/three/three.module.min.js';
import {createNativeEffectApplied} from '/native-effect-applied.js';
import {mountDuelScene} from '/duel-scene.js';
const output=document.querySelector('#effect-gpu'),results=[],errors=[],loaded=new Map(),frames=new Map();
const originalLoad=THREE.TextureLoader.prototype.load,originalBeforeRender=THREE.Scene.prototype.onBeforeRender,
  originalRAF=window.requestAnimationFrame,originalCancel=window.cancelAnimationFrame,originalError=console.error;
let overlay=null,clock=0,frameId=0;
console.error=(...args)=>{errors.push(args.map(String).join(' '));originalError(...args);};
THREE.TextureLoader.prototype.load=function(url,onLoad,onProgress,onError) {
  return originalLoad.call(this,url,texture=>{if(url.startsWith('/card-image/'))loaded.set(url,texture);onLoad?.(texture);},onProgress,onError);
};
THREE.Scene.prototype.onBeforeRender=function(renderer,world,camera,...rest) {
  originalBeforeRender.call(this,renderer,world,camera,...rest);
  const mesh=world.children.find(child=>child.userData.kind==='native-effect-applied-card');
  if(mesh)overlay={renderer,world,camera,mesh};
};
const check=(value,message)=>{if(!value)throw new Error(message);};
const close=(actual,expected)=>Math.abs(actual-expected)<.01;
const waitFor=async(predicate,message)=>{const end=performance.now()+5000;while(!predicate()){if(performance.now()>end)throw new Error(message);await new Promise(resolve=>setTimeout(resolve,10));}};
const pixels=renderer=>{
  const gl=renderer.getContext(),width=gl.drawingBufferWidth,height=gl.drawingBufferHeight,value=new Uint8Array(width*height*4);
  gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,value);
  check(gl.getError()===gl.NO_ERROR&&!errors.length,'Effect emitted a GPU/shader error: '+errors.join('\n'));
  return {width,height,value};
};
const pixel=(image,x,y)=>[...image.value.slice(((image.height-1-Math.floor(y))*image.width+Math.floor(x))*4,((image.height-1-Math.floor(y))*image.width+Math.floor(x))*4+4)];
const isColor=(actual,expected)=>expected.every((value,index)=>Math.abs(actual[index]-value)<=8);
const bounds=()=>{
  const {camera,mesh}=overlay,width=camera.right,scale=overlay.renderer.domElement.width/width;
  return {left:(mesh.position.x-96)*scale,right:(mesh.position.x+96)*scale,top:(-mesh.position.y-140)*scale,
    width:192*scale,height:280*scale,nativeRight:mesh.position.x+96-width};
};
const fullCard=image=>{
  const box=bounds(),source=(x,y)=>pixel(image,box.left+x*box.width/590,box.top+y*box.height/860);
  check(isColor(source(12,12),[88,42,22]),'Effect omitted its full card frame');
  check(isColor(source(100,70),[246,205,115]),'Effect omitted its full card name region');
  check(isColor(source(295,300),[33,79,187]),'Effect omitted its full card illustration');
  check(isColor(source(200,650),[255,233,203]),'Effect omitted its full card effect-text region');
};
try {
  const texture=await new Promise((resolve,reject)=>new THREE.TextureLoader().load('/card-image/59822133',resolve,undefined,reject));
  texture.colorSpace=THREE.SRGBColorSpace;texture.userData.assetReady=true;
  check(texture.image.naturalWidth===590&&texture.image.naturalHeight===860,'Full card fixture was cropped');
  const renderer=new THREE.WebGLRenderer({alpha:false,antialias:false,preserveDrawingBuffer:true});
  renderer.setPixelRatio(1);renderer.autoClear=false;renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.setClearColor(0xffffff,1);
  for(const [width,height] of [[640,360],[360,640]]) {
    renderer.setSize(width,height);const effect=createNativeEffectApplied(()=>texture);
    const draw=elapsed=>{effect.update(elapsed,1,width/height);renderer.clear();effect.render(renderer);return pixels(renderer);};
    try {
      overlay=null;effect.play({id:1,type:'effect_applied',card:{code:59822133}},0);
      const entrance=draw(0);check(overlay&&close(bounds().nativeRight,200),'MessageCard did not begin beyond the right edge');
      check(entrance.value.every((value,index)=>index%4===3||value===255),'Offscreen entry drew visible pixels');
      draw(150);check(close(bounds().nativeRight,12.5),'MessageCard did not use the native OutQuad entry');
      const settled=draw(300),box=bounds();check(close(box.nativeRight,-50)&&close(box.top,160*height/1080),'MessageCard did not settle at the native right/top inset');
      check(box.left>0&&box.right<width&&box.top+box.height<height,'MessageCard lay outside the viewport');fullCard(settled);
      draw(3299);check(close(bounds().nativeRight,-50),'MessageCard did not retain its three-second hold');
      draw(3450);check(close(bounds().nativeRight,137.5),'MessageCard did not slide back outside the viewport');
      const cleared=draw(3600);check(overlay.world.children.length===0,'MessageCard was not removed at 3.6 seconds');
      check(cleared.value.every((value,index)=>index%4===3||value===255),'MessageCard left stale pixels after cleanup');
      results.push({kind:'overlay',width,height,fullCard:true,entry:200,settled:-50,clearedAt:3600,whiteBackground:true});
    } finally {effect.dispose();}
  }
  renderer.dispose();renderer.forceContextLoss();texture.dispose();
  window.requestAnimationFrame=callback=>{frames.set(++frameId,callback);return frameId;};window.cancelAnimationFrame=id=>frames.delete(id);
  const tick=now=>{clock=now;const [id,callback]=frames.entries().next().value||[];if(callback){frames.delete(id);callback(now);}};
  for(const antialias of [0,5]) {
    overlay=null;clock=1000;const cards=[],notices=[],scene=mountDuelScene(document.querySelector('#field'),{
      playerId:'A',antialias,presentationClock:{now:()=>clock},onError:error=>errors.push(error.message),
      onCard:card=>cards.push(card),onPresentationCard:event=>notices.push(event)});
    const empty={hand:[],monster:[],spell:[],deck:[],extra:[]},card={code:1,player:0,location:4,sequence:0,position:1,type:17,atk:3000,def:2500},
      base={id:'effect-gpu-'+antialias,revision:1,status:'playing',turn:1,phase:'主要阶段1',phase_code:4,scene_id:'light-court',
        animations_enabled:true,antialias,board:{viewer_side:0},events:[],
        players:[{id:'A',lp:8000,zones:{...empty,monster:[card]}},{id:'B',lp:8000,zones:empty}]};
    try {
      scene.update(base);await scene.ready;await waitFor(()=>loaded.has('/card-image/1?width=352'),'Field card did not load');tick(1000);
      const hint={id:1,type:'effect_applied',native_message:2,hint_type:10,card:{code:59822133,name:'青眼精灵龙'}},
        prompt={id:'next-target',kind:15,min:1,max:1,actions:[{id:'target',kind:'select',card}]};
      scene.update({...base,revision:2,prompt,events:[hint,{id:2,type:'phase',phase:512}]});tick(1000);
      check(scene.pendingPublicEventCount===0&&scene.pendingPresentationDuration===0,'HINT_CARD or image loading stalled the rules queue');
      await waitFor(()=>loaded.has('/card-image/59822133?width=352'),'Applied effect full card did not load');tick(1000);tick(1300);
      check(overlay&&overlay.mesh.userData.cardCode===59822133&&close(bounds().nativeRight,-50),'Duel canvas did not draw its GPU effect-application card');
      fullCard(pixels(overlay.renderer));check(notices.length===1&&notices[0].event.id===1,'Effect inspector was not updated exactly once');
      check(scene.pendingPresentationDuration===0,'Visible MessageCard blocked the next field interaction');
      const point=scene.project({player:0,location:4,sequence:0});
      scene.canvas.dispatchEvent(new MouseEvent('click',{clientX:point.clientX,clientY:point.clientY,button:0,detail:1}));
      check(cards.length===1&&cards[0].code===1,'MessageCard consumed the next target-selection click');
      tick(4600);check(overlay.world.children.length===0&&scene.pendingPresentationDuration===0,'Duel MessageCard did not clean up at 3.6 seconds');
      results.push({kind:'duel',antialias,fullCard:true,queueDrained:true,fieldClickable:true,clearedAt:3600});
    } finally {scene.dispose();}
  }
  output.textContent=JSON.stringify(results);
} catch(error) {output.textContent=JSON.stringify([{error:error.message}]);}
finally {
  window.requestAnimationFrame=originalRAF;window.cancelAnimationFrame=originalCancel;
  THREE.TextureLoader.prototype.load=originalLoad;THREE.Scene.prototype.onBeforeRender=originalBeforeRender;console.error=originalError;
}
</script></body></html>`;

const fullCardFixture='<svg xmlns="http://www.w3.org/2000/svg" width="590" height="860"><rect width="590" height="860" fill="#582a16"/><rect x="32" y="35" width="526" height="76" fill="#f6cd73"/><rect x="60" y="150" width="470" height="360" fill="#214fbb"/><rect x="45" y="555" width="500" height="230" fill="#ffe9cb"/></svg>';

test('effect-application MessageCard renders its native slide and full image without blocking the duel GPU', {timeout:30000},async t=>{
  const servedCards=new Set(),server=http.createServer((request,response)=>{
    const name=new URL(request.url,'http://localhost').pathname;
    if(name==='/effect.html'){response.setHeader('Content-Type','text/html');response.end(fixture);return;}
    if(/^\/card-image\/\d+$/.test(name)){servedCards.add(request.url);response.setHeader('Content-Type','image/svg+xml');const small=new URL(request.url,'http://localhost').searchParams.get('width')==='352';response.end(fullCardFixture.replace('width="590" height="860"',small?'width="352" height="512" viewBox="0 0 590 860"':'width="590" height="860"'));return;}
    const target=path.resolve(client,'.'+name);
    if(!target.startsWith(client)||!fs.existsSync(target)||!fs.statSync(target).isFile()){response.writeHead(404);response.end();return;}
    response.setHeader('Content-Type',({'.js':'text/javascript','.json':'application/json','.png':'image/png','.svg':'image/svg+xml',
      '.webp':'image/webp','.bin':'application/octet-stream','.woff2':'font/woff2'})[path.extname(target)]||'application/octet-stream');
    fs.createReadStream(target).pipe(response);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const measured=await runChromium(`http://127.0.0.1:${server.address().port}/effect.html`,t.signal);
    assert.ok(!measured[0]?.error,measured[0]?.error);
    assert.deepEqual(measured,[
      ...[[640,360],[360,640]].map(([width,height])=>({kind:'overlay',width,height,fullCard:true,entry:200,settled:-50,clearedAt:3600,whiteBackground:true})),
      ...[0,5].map(antialias=>({kind:'duel',antialias,fullCard:true,queueDrained:true,fieldClickable:true,clearedAt:3600})),
    ]);
    assert.deepEqual([...servedCards].sort(),['/card-image/1?width=352','/card-image/59822133','/card-image/59822133?width=352']);
  } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
