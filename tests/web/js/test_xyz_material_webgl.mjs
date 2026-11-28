/** Original field Xyz material directors must reach WebGL, not the Extra pile. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {findChromium} from './helpers/chromium-layout.mjs';

const client=fileURLToPath(new URL('../../../clients/web/',import.meta.url));
const delay=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
async function runChromium(url,signal) {
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-xyz-chromium-')),
    child=spawn(findChromium(),['--headless=new','--disable-extensions','--disable-background-networking','--no-first-run','--no-default-browser-check',
      '--use-angle=swiftshader','--enable-unsafe-swiftshader','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',
      `--user-data-dir=${profile}`,...(process.getuid?.()===0?['--no-sandbox']:[]),'about:blank'],
      {detached:process.platform!=='win32',stdio:'ignore'}),pending=new Map(),deadline=Date.now()+35000;
  let socket,startupError,nextId=0,exited=false;child.once('error',error=>{startupError=error;});
  const closed=new Promise(resolve=>child.once('close',()=>{exited=true;resolve();}));
  const check=()=>{if(signal.aborted)throw new Error('Xyz GPU test was aborted');if(Date.now()>deadline)throw new Error('Xyz GPU test exceeded its deadline');};
  try {
    const portFile=path.join(profile,'DevToolsActivePort');
    while(!fs.existsSync(portFile)){check();if(startupError)throw startupError;if(exited)throw new Error('Test Chromium exited before opening its debugger');await delay(25);}
    const port=Number(fs.readFileSync(portFile,'utf8').split('\n')[0]),targets=await(await fetch(`http://127.0.0.1:${port}/json/list`,{signal})).json();
    socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',()=>reject(new Error('Test Chromium debugger failed')),{once:true});});
    socket.addEventListener('message',event=>{const value=JSON.parse(event.data),request=pending.get(value.id);if(!request)return;pending.delete(value.id);clearTimeout(request.timer);value.error?request.reject(new Error(value.error.message)):request.resolve(value.result);});
    const call=(method,params={})=>new Promise((resolve,reject)=>{check();const id=++nextId,timer=setTimeout(()=>{pending.delete(id);reject(new Error('Xyz GPU debugger timed out'));},Math.max(1,deadline-Date.now()));pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});
    await call('Page.navigate',{url});
    while(true) {
      const value=await call('Runtime.evaluate',{expression:"document.getElementById('xyz-gpu')?.textContent||''",returnByValue:true});
      if(value.result?.value)return JSON.parse(value.result.value);check();await delay(25);
    }
  } finally {
    for(const request of pending.values()){clearTimeout(request.timer);request.reject(new Error('Xyz GPU browser was closed'));}pending.clear();socket?.close();
    // Signal only the owned process group while its leader is still alive.
    if(!exited&&child.pid) {
      if(process.platform==='win32')child.kill();
      else try{process.kill(-child.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}
      await Promise.race([closed,delay(500)]);
      if(!exited) {
        if(process.platform==='win32')child.kill('SIGKILL');
        else try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}
      }
    }
    if(!await Promise.race([closed.then(()=>true),delay(1500).then(()=>false)]))throw new Error('Owned Chromium did not close');
    fs.rmSync(profile,{recursive:true,force:true});
  }
}

const fixture=`<!doctype html><html><body><div id="field" style="width:640px;height:360px"></div><pre id="xyz-gpu"></pre><script type="module">
import * as THREE from '/lib/three/three.module.min.js';
import {mountDuelScene} from '/duel-scene.js';
import {createNativePileTimeline} from '/native-pile-timeline.js';
import {NATIVE_XYZ_MATERIAL} from '/assets/mac-duel-effects/xyz-material-data.js';
const output=document.querySelector('#xyz-gpu'),errors=[],results=[],callbacks=new Map(),loaded=new Map(),hooked=new WeakSet();
let clock=0,id=0,active=null,world=null,scene=null,duelRenderer=null;
const originalLoad=THREE.TextureLoader.prototype.load,originalBefore=THREE.Scene.prototype.onBeforeRender,originalError=console.error;
THREE.TextureLoader.prototype.load=function(url,onLoad,onProgress,onError){
  return originalLoad.call(this,url,texture=>{loaded.set(url,texture);onLoad?.(texture);},onProgress,error=>{if(url.includes('xyz-material-')||url.startsWith('/card-image/'))errors.push('Texture failed: '+url);onError?.(error);});
};
const rootFor=mesh=>{for(let node=mesh;node;node=node.parent)if(node.userData.kind==='native-xyz-material')return node;return null;};
THREE.Scene.prototype.onBeforeRender=function(...args){
  originalBefore?.apply(this,args);
  if(this.children.some(child=>child.userData.kind==='activation-backdrop')){world=this;duelRenderer=args[0];}
  this.traverse(mesh=>{
    if(!mesh.isMesh||hooked.has(mesh))return;hooked.add(mesh);const original=mesh.onBeforeRender;
    mesh.onBeforeRender=function(...renderArgs){
      original?.apply(this,renderArgs);if(!active)return;const root=rootFor(this);if(!root)return;
      const draw={event:root.userData.presentationEventId,kind:this.userData.kind||'',name:this.name,vertices:this.geometry.getAttribute('position')?.count||0};
      if(draw.kind==='native-pile-front') {
        const texture=this.userData.nativeCardImage;
        if(texture?.image!==loaded.get('/card-image/89631139?width=352')?.image||texture?.userData.assetReady!==true||texture.image.naturalWidth!==352||texture.image.naturalHeight!==512)
          throw new Error('Xyz dummy did not render the ready full material card');
      }
      active.push(draw);
    };
  });
};
window.requestAnimationFrame=callback=>{callbacks.set(++id,callback);return id;};window.cancelAnimationFrame=key=>callbacks.delete(key);
const tick=time=>{clock=time;active=[];const [key,callback]=callbacks.entries().next().value||[];if(callback){callbacks.delete(key);callback(time);}return active;};
console.error=(...args)=>{errors.push(args.map(String).join(' '));originalError(...args);};
const waitFor=async(predicate,message)=>{const end=performance.now()+4000;while(!predicate()){if(performance.now()>end)throw new Error(message);await new Promise(resolve=>setTimeout(resolve,10));}};
const check=condition=>{if(!condition)throw new Error('Xyz GPU invariant failed');};
const checkGPU=()=>{const gl=scene.canvas.getContext('webgl2');if(!gl||gl.getError()!==gl.NO_ERROR||errors.length)throw new Error('Xyz WebGL failure: '+errors.join('\\n'));};
const roots=()=>world.children.filter(root=>root.userData.kind==='native-xyz-material').sort((a,b)=>a.userData.presentationEventId-b.userData.presentationEventId);
const cardRecords=()=>{const result=[];world.traverse(object=>{if(['card','presentation-card'].includes(object.userData.kind))result.push(object.userData.record);});return result;};
const zones=()=>({hand:[],monster:[],spell:[],deck:[],extra:[]});
function checkRasterizedTails() {
  const data=NATIVE_XYZ_MATERIAL.variants.XYZTrailFieldCard01,
    cue=createNativePileTimeline({prefab:'XYZTrailFieldCard01',data,card:{code:89631139},backURL:'/card-image/89631139',loadTexture:url=>{const texture=loaded.get(url.startsWith('/card-image/')?url+'?width=352':url);if(!texture)throw new Error('Raster texture was not ready: '+url);return texture;}}),
    isolated=new THREE.Scene(),camera=new THREE.OrthographicCamera(-100,100,100,-100,.1,1000),
    target=new THREE.WebGLRenderTarget(128,128),previousTarget=duelRenderer.getRenderTarget(),previousColor=duelRenderer.getClearColor(new THREE.Color()),
    previousAlpha=duelRenderer.getClearAlpha(),previousAutoClear=duelRenderer.autoClear,meshes=[];
  isolated.add(cue.root);camera.position.z=300;camera.updateMatrixWorld();cue.update(400,camera);
  cue.root.traverse(mesh=>{if(mesh.userData.kind==='native-xyz-trail')meshes.push(mesh);});
  try {
    duelRenderer.setRenderTarget(target);duelRenderer.setClearColor(0,0);duelRenderer.autoClear=true;
    for(const name of ['Trail','TrailCore']) {
      cue.update(400,camera);
      for(const mesh of meshes)mesh.visible=mesh.userData.nativeTrailName===name;
      const selected=meshes.find(mesh=>mesh.visible);check(selected);
      selected.geometry.computeBoundingBox();cue.root.updateMatrixWorld(true);
      const bounds=selected.geometry.boundingBox.clone().applyMatrix4(selected.matrixWorld),center=bounds.getCenter(new THREE.Vector3()),size=bounds.getSize(new THREE.Vector3()),span=Math.max(size.x,size.y,2)*.55;
      camera.left=-span;camera.right=span;camera.top=span;camera.bottom=-span;camera.position.set(center.x,center.y,center.z+300);camera.lookAt(center);camera.updateProjectionMatrix();camera.updateMatrixWorld();
      cue.update(400,camera);for(const mesh of meshes)mesh.visible=mesh.userData.nativeTrailName===name;
      duelRenderer.render(isolated,camera);const pixels=new Uint8Array(128*128*4);duelRenderer.readRenderTargetPixels(target,0,0,128,128,pixels);
      let visible=0;for(let offset=0;offset<pixels.length;offset+=4)if(pixels[offset+3]>0&&pixels[offset]+pixels[offset+1]+pixels[offset+2]>0)visible++;
      if(!visible)throw new Error('Original Xyz ribbon rendered no visible pixels: '+name);checkGPU();
    }
  } finally {duelRenderer.autoClear=previousAutoClear;duelRenderer.setRenderTarget(previousTarget);duelRenderer.setClearColor(previousColor,previousAlpha);target.dispose();cue.dispose();}
}
try {
  for(const viewer of [0,1])for(const defense of [false,true]) {
    world=null;clock=0;scene=mountDuelScene(document.querySelector('#field'),{playerId:'observer',presentationClock:{now:()=>clock},onError:error=>errors.push(error.message)});
    const materials=[0,1].map(sequence=>({code:89631139,name:'Blue-Eyes White Dragon',player:0,location:4,sequence,position:defense&&sequence===1?4:1,type:17,level:8,atk:3000,def:2500})),
      host={code:63767246,name:'Number 38',player:0,location:64,sequence:0,position:8,type:0x800021,rank:8,atk:3000,def:2500},
      base={id:'xyz-webgl-'+viewer+'-'+defense,turn:1,status:'playing',spectator:true,phase:'主要阶段1',phase_code:4,events:[],animations_enabled:true,
        board:{viewer_side:viewer},players:[{id:'A',lp:8000,zones:{...zones(),monster:materials,extra:[host]}},{id:'B',lp:8000,zones:zones()}]};
    scene.update(base,{seek:true});await scene.ready;tick(0);
    await waitFor(()=>loaded.has('/card-image/89631139?width=352'),'Full material card failed to load');tick(1000);
    const originals=cardRecords().filter(record=>record.card.code===89631139).sort((a,b)=>a.card.sequence-b.card.sequence)
      .map(record=>({record,position:record.group.position.clone()}));check(originals.length===2);
    const events=materials.map((card,index)=>({id:index+1,type:'move',native_message:50,card,from:{player:0,location:4,sequence:index},to:{player:0,location:64,sequence:0},
      from_position:card.position,to_position:index,from_overlay:false,to_overlay:true,reason:0x200008})),
      next={...base,events,players:[{...base.players[0],zones:{...base.players[0].zones,monster:[],extra:[{...host,materials:[89631139,89631139]}]}},base.players[1]]};
    scene.update(next);tick(1000);
    const cues=roots();check(cues.length===2);
    await waitFor(()=>cues.every(root=>{let ready=true;root.traverse(mesh=>{if(!mesh.isMesh)return;const texture=mesh.material.map||mesh.material.userData.nativeXyzUniforms?.nativeXyzTexture.value;if(texture?.userData.assetReady===false)ready=false;});return ready;}),'Original Xyz textures failed to load');
    const stationary=()=>cues.forEach((root,index)=>{check(root.position.distanceTo(originals[index].position)<1e-8);});
    stationary();check(scene.pendingPresentationDuration===400);
    const first=tick(1040);checkGPU();check(first.some(draw=>draw.event===1&&draw.kind==='native-pile-front'));check(!first.some(draw=>draw.event===2));
    stationary();const second=tick(1240);checkGPU();check(second.some(draw=>draw.event===2&&draw.kind==='native-pile-front'));
    check(!cardRecords().includes(originals[0].record));check(scene.pendingPresentationDuration===160);
    const tails=tick(1360);checkGPU();stationary();
    for(const event of [1,2])check(tails.some(draw=>draw.event===event&&draw.kind!=='native-pile-front'&&draw.vertices>3));
    check(!tails.some(draw=>draw.kind==='native-pile-front'));
    tick(1400);checkGPU();check(scene.pendingPresentationDuration===0);check(roots().length===2);
    check(!cardRecords().some(record=>record.card.code===89631139));stationary();
    if(viewer===0&&!defense)checkRasterizedTails();
    tick(1200+NATIVE_XYZ_MATERIAL.variants.XYZTrailFieldCard01.duration+1);checkGPU();check(roots().length===0);
    results.push({viewer,defense,fullCard:true,stationary:true,tailRendered:true,pendingWait:400,extraCount:next.players[0].zones.extra.length});
    scene.dispose();scene=null;
  }
  output.textContent=JSON.stringify(results);
}catch(error){output.textContent=JSON.stringify([{error:error.message}]);}
finally{scene?.dispose();THREE.TextureLoader.prototype.load=originalLoad;THREE.Scene.prototype.onBeforeRender=originalBefore;console.error=originalError;}
</script></body></html>`;

const cardFixture=code=>`<svg xmlns="http://www.w3.org/2000/svg" width="590" height="860"><rect width="590" height="860" fill="#582a16"/><rect x="32" y="35" width="526" height="76" fill="#f6cd73"/><text x="50" y="92" font-size="28">FULL CARD ${code}</text><rect x="60" y="150" width="470" height="360" fill="#214fbb"/><circle cx="295" cy="325" r="100" fill="#64bbff"/><rect x="45" y="555" width="500" height="230" fill="#ffe9cb"/><text x="65" y="600" font-size="22">[Dragon / Normal]</text><text x="340" y="818" fill="white" font-size="20">ATK/3000 DEF/2500</text></svg>`;

test('both field Xyz materials render their full-card dummy and native tails on WebGL for both viewers and defense',{timeout:40000},async t=>{
  const server=http.createServer((request,response)=>{
    const name=new URL(request.url,'http://localhost').pathname;
    if(name==='/xyz.html'){response.setHeader('Content-Type','text/html');response.end(fixture);return;}
    if(/^\/card-image\/\d+$/.test(name)){response.setHeader('Content-Type','image/svg+xml');const small=new URL(request.url,'http://localhost').searchParams.get('width')==='352';response.end(cardFixture(name.split('/').at(-1)).replace('width="590" height="860"',small?'width="352" height="512" viewBox="0 0 590 860"':'width="590" height="860"'));return;}
    const target=path.resolve(client,'.'+name);
    if(!target.startsWith(client)||!fs.existsSync(target)||!fs.statSync(target).isFile()){response.writeHead(404);response.end();return;}
    response.setHeader('Content-Type',({'.js':'text/javascript','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.bin':'application/octet-stream','.woff2':'font/woff2'})[path.extname(target)]||'application/octet-stream');
    fs.createReadStream(target).pipe(response);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const measured=await runChromium(`http://127.0.0.1:${server.address().port}/xyz.html`,t.signal);
    assert.ok(!measured[0]?.error,measured[0]?.error);assert.equal(measured.length,4);
    assert.deepEqual(measured.map(item=>[item.viewer,item.defense]),[[0,false],[0,true],[1,false],[1,true]]);
    assert.ok(measured.every(item=>item.fullCard&&item.stationary&&item.tailRendered&&item.pendingWait===400&&item.extraCount===1));
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
