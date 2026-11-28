/** Real Chromium/SwiftShader scene pixels and recovery using public static assets. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {findChromium} from './helpers/chromium-layout.mjs';
import {closeOwnedCrashpad} from './helpers/owned-crashpad.mjs';

const delay=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
async function reclaimChromium(child,closed,isClosed,isExited,record,lifecycle) {
  if(!child?.pid||isClosed())return;
  // An already closing process can finish naturally. An exited parent can
  // still have draining pipes, but cannot establish group ownership anymore.
  await Promise.race([closed,delay(200)]);
  if(isClosed())return;
  if(process.platform==='win32') {
    if(!isExited()) {
      record('taskkill');
      const taskkill=spawn('taskkill',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore'});
      await new Promise(resolve=>{taskkill.once('close',resolve);taskkill.once('error',resolve);});
    }
  }else{
    let canSignal=true;
    const signal=value=>{
      if(!canSignal||isClosed()||isExited())return;
      record(value);
      try{process.kill(-child.pid,value);}catch(error){if(!['ESRCH','EPERM'].includes(error.code))throw error;canSignal=false;record(error.code);}
    };
    // macOS Crashpad inherits stderr and can outlive a TERM'ed browser leader.
    // Reap the completed test's group while its live leader still proves
    // ownership, rather than losing that proof before a second signal.
    signal('SIGKILL');
  }
  const completed=await Promise.race([closed.then(()=>true),delay(3000).then(()=>false)]);
  if(!completed) {
    const details={events:lifecycle,exitCode:child.exitCode,signalCode:child.signalCode,
      stdout:child.stdout?{ended:child.stdout.readableEnded,destroyed:child.stdout.destroyed}:null,
      stderr:child.stderr?{ended:child.stderr.readableEnded,destroyed:child.stderr.destroyed}:null};
    throw new Error('The test-owned Chromium did not close its output pipes\nChromium lifecycle: '+JSON.stringify(details));
  }
}
const client=fileURLToPath(new URL('../../../clients/web/',import.meta.url)),
  melodyFixture=fileURLToPath(new URL('../fixtures/native-melody-summon-scene.json',import.meta.url));
const fixture=`<!doctype html><html><body style="margin:0"><div id="field" style="width:640px;height:360px"></div>
<script type="module">
import * as THREE from '/lib/three/three.module.min.js';
import {mountDuelScene} from '/duel-scene.js';
import {createDuelPresentationClock} from '/duel-presentation-sync.js';
window.testContextRecovery=async()=>{
  const changes=[],scene=mountDuelScene(document.querySelector('#field'),{playerId:'A',antialias:5,onError(){},onContextChange:state=>changes.push(state.lost)});
  const check=(value,message)=>{if(!value)throw new Error(message);};
  const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  const displayed=async()=>{for(let i=0;i<240;i++){await frame();if(!scene.contextLost&&!scene.pendingPresentationDuration)return;}throw new Error('Scene never displayed a usable frame');};
  try{
    const state={id:'isolated-context-test',revision:1,turn:1,status:'playing',board:{viewer_side:0},events:[],animations_enabled:true,players:[{id:'A',lp:8000,zones:{hand:[],monster:[],spell:[],deck:[],extra:[]}},{id:'B',lp:8000,zones:{hand:[],monster:[],spell:[],deck:[],extra:[]}}]};
    scene.update(state);await scene.ready;await displayed();
    const gl=scene.canvas.getContext('webgl2'),extension=gl?.getExtension('WEBGL_lose_context');
    check(extension,'Chromium must provide a real restorable WebGL2 context');
    const lost=new Promise(resolve=>scene.canvas.addEventListener('webglcontextlost',resolve,{once:true}));
    extension.loseContext();await lost;
    check(scene.contextLost&&scene.pendingPresentationDuration>0,'Lost GPU was incorrectly acknowledged');
    scene.update({...state,revision:2,players:state.players.map((player,index)=>({...player,lp:index?8000:6500})),events:[{id:1,type:'damage',player:0,amount:1500,resulting_lp:6500}]});
    await frame();check(scene.contextLost&&scene.pendingPresentationDuration>0,'Lost GPU advanced presentation');
    const restored=new Promise(resolve=>scene.canvas.addEventListener('webglcontextrestored',()=>resolve({blocked:scene.contextLost&&scene.pendingPresentationDuration>0,changes:[...changes]}),{once:true}));
    extension.restoreContext();const beforeFrame=await restored;
    check(beforeFrame.blocked,'Native restore event released input before rendering');
    check(beforeFrame.changes.length===1&&beforeFrame.changes[0]===true,'Restoration was announced before a valid GPU frame');
    await displayed();check(!gl.isContextLost(),'The native GPU context remains lost');
    check(scene.presentedLifePoints[0]===6500,'Restored scene did not use the latest authoritative snapshot');
    check(changes.length===2&&changes[0]===true&&changes[1]===false,'Context status was not recovered exactly once');
    return {webgl2:true,taa:true,blockedUntilFrame:beforeFrame.blocked,recovered:!scene.contextLost,latestLifePoints:scene.presentedLifePoints[0],changes};
  }finally{scene.dispose();}
};
window.testAffordanceRendering=async()=>{
  const host=document.querySelector('#field');host.style.width='1280px';host.style.height='800px';
  const original=THREE.Scene.prototype.onAfterRender,results=[],errors=[];
  let rendered;
  // Observe the shipping scene after drawing, without replacing its geometry,
  // materials, renderer, camera clipping or native highlight textures.
  THREE.Scene.prototype.onAfterRender=function(renderer,world,camera){
    original.call(this,renderer,world,camera);
    const cards=[];world.traverse(object=>{if(object.userData.kind==='card')cards.push(object.userData.record);});
    if(cards.length)rendered={renderer,cards};
  };
  try{
    for(const mode of [0,5])for(const viewer of [0,1]){
      rendered=null;
      const scene=mountDuelScene(host,{playerId:viewer?'B':'A',antialias:mode,presentationClock:{now:()=>1000},onError:error=>errors.push(String(error))});
      try{
        const card={code:10045474,player:0,location:8,sequence:0,position:2,name:'无限泡影'},empty={hand:[],monster:[],spell:[],deck:[],extra:[]},
          state={id:'isolated-affordance-'+mode+'-'+viewer,revision:1,turn:1,status:'playing',scene_id:'light-court',scene_enabled:true,antialias:mode,board:{viewer_side:viewer},events:[],animations_enabled:true,
            players:[{id:'A',lp:8000,zones:{...empty,spell:[card]}},{id:'B',lp:8000,zones:empty}]};
        const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve)),
          displayed=async()=>{for(let i=0;i<18;i++)await frame();if(!rendered||scene.pendingPresentationDuration)throw new Error('The real affordance scene did not settle');},
          pixels=()=>new Promise(resolve=>requestAnimationFrame(()=>{
            const gl=scene.canvas.getContext('webgl2'),width=gl.drawingBufferWidth,height=gl.drawingBufferHeight,value=new Uint8Array(width*height*4);
            // Read the final canvas in the same animation frame, including TAA.
            gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,value);resolve({value,width,height});
          }));
        scene.update(state);await scene.ready;await displayed();const before=await pixels();
        scene.update({...state,revision:2,prompt:{id:'set-chain',kind:16,actions:[{id:'activate',kind:'activate',card}]}});
        await displayed();const after=await pixels(),record=rendered.cards[0];
        if(!record.highlight.visible||!record.glow.visible)throw new Error('The real native activation affordance must remain visible');
        if(!record.material.map.image?.currentSrc?.endsWith('/assets/mac-appearance/sleeve/1070001.png'))throw new Error('The native sleeve must finish loading');
        const rectangle=scale=>{
          const x=record.face.geometry.parameters.width*scale,y=record.face.geometry.parameters.height*scale;
          return [[-x,-y],[x,-y],[x,y],[-x,y]].map(([x,y])=>new THREE.Vector3(x,y,0).applyMatrix4(record.face.matrixWorld).project(scene.camera)).map(point=>[(point.x+1)*after.width/2,(point.y+1)*after.height/2]);
        },corners=rectangle(.4),cardEdges=rectangle(.5),outer=rectangle(.9);
        const inside=(x,y,points=corners)=>{
          let sign;for(let i=0;i<4;i++){
            const a=points[i],b=points[(i+1)%4],cross=(b[0]-a[0])*(y-a[1])-(b[1]-a[1])*(x-a[0]);
            if(cross===0)continue;const current=cross>0;if(sign!==undefined&&sign!==current)return false;sign=current;
          }return true;
        };
        let samples=0,changed=0,maxDelta=0,outsideChanged=0,darkest=765,brightest=0;
        for(let y=Math.max(0,Math.floor(Math.min(...outer.map(p=>p[1]))));y<Math.min(after.height,Math.ceil(Math.max(...outer.map(p=>p[1]))));y++)
          for(let x=Math.max(0,Math.floor(Math.min(...outer.map(p=>p[0]))));x<Math.min(after.width,Math.ceil(Math.max(...outer.map(p=>p[0]))));x++)if(inside(x+.5,y+.5,outer)){
            const offset=(y*after.width+x)*4,delta=Math.max(...[0,1,2].map(channel=>Math.abs(before.value[offset+channel]-after.value[offset+channel])));
            if(inside(x+.5,y+.5)){
              const brightness=before.value[offset]+before.value[offset+1]+before.value[offset+2];
              darkest=Math.min(darkest,brightness);brightest=Math.max(brightest,brightness);
              samples++;if(delta>2)changed++;maxDelta=Math.max(maxDelta,delta);
            }else if(!inside(x+.5,y+.5,cardEdges)&&delta>2)outsideChanged++;
          }
        results.push({mode,viewer,samples,changed,maxDelta,outsideChanged,textured:brightest-darkest>100,cards:rendered.cards.length,visible:true});
      }finally{scene.dispose();}
    }
    if(errors.length)throw new Error(errors.join('; '));return results;
  }finally{THREE.Scene.prototype.onAfterRender=original;}
};
window.testShuffleRendering=async()=>{
  const host=document.querySelector('#field');host.style.width='1280px';host.style.height='800px';
  const original=THREE.Scene.prototype.onAfterRender,results=[],errors=[],frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  let clock=1000,capture=false,rendered;
  // Capture actual rendered hand groups, then sample their resolved sleeve
  // pixels before Chromium discards the framebuffer. Keep shipping materials.
  THREE.Scene.prototype.onAfterRender=function(renderer,world,camera){
    original.call(this,renderer,world,camera);
    if(!capture)return;
    const cards=[];world.traverse(object=>{if(object.userData.kind==='card'&&object.userData.record.zone==='hand')cards.push(object.userData.record);});
    if(cards.length!==6)return;
    capture=false;
    const width=renderer.domElement.width,height=renderer.domElement.height;
    rendered={at:clock,renderer,cards:cards.map(record=>{
      const towardCamera=camera.position.clone().sub(record.group.position).normalize(),normal=new THREE.Vector3(0,1,0).applyQuaternion(record.group.quaternion),
        frontFacing=normal.dot(towardCamera)>0;
      const sleevePoints=[];
      // Central cards are unobscured both at rest and at the gathered centre.
      if(record.card.sequence===1&&!frontFacing)for(let y=1;y<10;y++)for(let x=1;x<10;x++){
        const point=new THREE.Vector3((x/10-.5)*6.2*.8,frontFacing?.056:-.056,(y/10-.5)*9.03*.8).applyMatrix4(record.group.matrixWorld).project(camera),
          px=Math.floor((point.x+1)*width/2),py=Math.floor((point.y+1)*height/2);
        if(px<0||py<0||px>=width||py>=height)continue;
        sleevePoints.push([px,py]);
      }
      const interiorCount=sleevePoints.length;
      if(interiorCount)for(let x=-5.25;x<=5.25;x+=.5)for(let z=-5.5;z<=5.5;z+=.5){
        if(Math.abs(x)<3.1&&Math.abs(z)<4.515)continue;
        const point=new THREE.Vector3(x,-.056,z).applyMatrix4(record.group.matrixWorld).project(camera),px=Math.floor((point.x+1)*width/2),py=Math.floor((point.y+1)*height/2);
        if(px>=0&&py>=0&&px<width&&py<height)sleevePoints.push([px,py]);
      }
      return {owner:record.card.player,sequence:record.card.sequence,known:Boolean(record.card.code),rotation:record.group.quaternion.toArray(),frontFacing,
        sleeveLoaded:Boolean(record.backMaterial.map.image?.width),sleevePoints,interiorCount,highlightVisible:record.highlight.visible};
    })};
  };
  try{
    for(const mode of [0,5])for(const viewer of [0,1]){
      clock=1000;rendered=null;
      const scene=mountDuelScene(host,{playerId:viewer?'B':'A',antialias:mode,presentationClock:{now:()=>clock},onError:error=>errors.push(String(error))});
      try{
        const empty={monster:[],spell:[],deck:[],extra:[]},state={id:'isolated-shuffle-'+mode+'-'+viewer,revision:1,turn:1,status:'playing',
          scene_id:'light-court',scene_enabled:true,antialias:mode,board:{viewer_side:viewer},events:[],animations_enabled:true,
          players:[0,1].map(owner=>({id:owner?'B':'A',lp:8000,zones:{...empty,hand:[0,1,2].map(sequence=>({code:owner===viewer?89631139:0,location:2,sequence,position:1}))}}))};
        scene.update(state);await scene.ready;
        const sample=async at=>{
          clock=at;capture=true;
          for(let i=0;i<120;i++){
            await frame();
            if(rendered?.at===at&&rendered.cards.every(card=>card.sleeveLoaded)){
              // TAA draws the world into an offscreen target first. Sample the
              // final default framebuffer only after its resolve has finished.
              const gl=rendered.renderer.getContext(),width=rendered.renderer.domElement.width,height=rendered.renderer.domElement.height,pixels=new Uint8Array(width*height*4);
              gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
              for(const card of rendered.cards){
                let darkest=765,brightest=0;card.pixels=[];
                for(const [index,[px,py]] of card.sleevePoints.entries()){
                  const offset=(py*width+px)*4,rgb=[pixels[offset],pixels[offset+1],pixels[offset+2]];card.pixels.push(rgb);
                  if(index<card.interiorCount){const brightness=rgb[0]+rgb[1]+rgb[2];darkest=Math.min(darkest,brightness);brightest=Math.max(brightest,brightness);}
                }
                card.samples=card.interiorCount;card.textureRange=brightest-darkest;delete card.sleevePoints;
              }
              return rendered;
            }
            capture=true;
          }
          throw new Error('Hand frame or native sleeve was not rendered');
        };
        const baseline=await sample(1000);results.push({mode,viewer,elapsed:-1,cards:baseline.cards});
        const shuffled={...state,revision:2,events:[{id:1,type:'shuffle_hand',player:0,count:3},{id:2,type:'shuffle_hand',player:1,count:3}]};
        scene.update(shuffled);
        // Each player's native message owns its own 300ms slot.
        for(const elapsed of [0,75,140,150,225,300,375,450,525,600]){
          const measured=await sample(1000+elapsed),result={mode,viewer,elapsed,cards:measured.cards};
          if(elapsed===(viewer?450:150)){
            const before=measured.cards.find(card=>card.owner===viewer&&card.sequence===1);
            scene.update({...shuffled,prompt:{id:'known-back-command',kind:11,actions:[{id:'activate',kind:'activate',card:{player:viewer,location:2,sequence:1}}]}});
            let shown;for(let flush=0;flush<3;flush++)shown=await sample(1000+elapsed);
            const after=shown.cards.find(card=>card.owner===viewer&&card.sequence===1);
            let interiorChanged=0,exteriorChanged=0;
            for(let index=0;index<before.pixels.length;index++)if(before.pixels[index].some((value,channel)=>Math.abs(value-after.pixels[index][channel])>2)){
              if(index<before.interiorCount)interiorChanged++;else exteriorChanged++;
            }
            result.affordance={mode,viewer,interiorChanged,exteriorChanged,samples:before.interiorCount,visible:after.highlightVisible};
            scene.update(shuffled);
          }
          results.push(result);
        }
        if(scene.pendingPresentationDuration)throw new Error('Completed shuffles were not acknowledged after a real GPU frame');
      }finally{scene.dispose();}
    }
    if(errors.length)throw new Error(errors.join('; '));for(const result of results)for(const card of result.cards)delete card.pixels;return results;
  }finally{THREE.Scene.prototype.onAfterRender=original;}
};
window.testMelodySummonRendering=async()=>{
  const host=document.querySelector('#field');host.style.width='1280px';host.style.height='800px';
  const source=await(await fetch('/native-melody-summon-scene.json')).json(),events=[],
    stages=source.stages.map(({state:raw})=>{
      const state=structuredClone(raw);events.push(...state.events);state.events=[...events];
      for(const player of state.players)for(const zone of ['deck','extra']){
        const pile=player.zones[zone];if(!Array.isArray(pile))player.zones[zone]=Array.from({length:pile.count},()=>({code:0}));
      }
      return {...state,animations_enabled:true,scene_id:'light-court',scene_enabled:true,settings:{master_rule:5}};
    }),original=THREE.Scene.prototype.onAfterRender,results=[],errors=[],frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  let rendered,draws=0;
  // Observe the actual world draw under both renderers. Targets are local to
  // their parent, so compare world matrices and the drawn camera projection.
  THREE.Scene.prototype.onAfterRender=function(renderer,world,camera){
    original.call(this,renderer,world,camera);
    const cards=[],ghosts=[];
    world.traverse(object=>{
      if(object.userData.kind==='card')cards.push(object.userData.record);
      else if(object.userData.kind==='presentation-card')ghosts.push(object.userData.record);
    });
    if(!cards.length)return;
    draws++;
    const width=renderer.domElement.width,height=renderer.domElement.height;
    rendered={width,height,ghosts:ghosts.length,cards:cards.map(record=>{
      const position=record.group.getWorldPosition(new THREE.Vector3()),rotation=record.group.getWorldQuaternion(new THREE.Quaternion()),
        targetPosition=record.target.position.clone().applyMatrix4(record.group.parent.matrixWorld),
        targetRotation=record.group.parent.getWorldQuaternion(new THREE.Quaternion()).multiply(record.target.quaternion),
        project=point=>{const ndc=point.project(camera);return {ndc:ndc.toArray(),x:(ndc.x+1)*width/2,y:(1-ndc.y)*height/2};},
        screen=project(position.clone()),geometry=record.face.geometry.parameters,
        corners=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,y])=>project(new THREE.Vector3(x*geometry.width/2,y*geometry.height/2,0).applyMatrix4(record.face.matrixWorld))),
        bounds={left:Math.min(...corners.map(point=>point.x)),right:Math.max(...corners.map(point=>point.x)),top:Math.min(...corners.map(point=>point.y)),bottom:Math.max(...corners.map(point=>point.y))};
      return {code:record.card.code,zone:record.zone,sequence:record.card.sequence,count:record.count,
        visible:record.group.visible,hidden:Boolean(record.presentationHidden),handPending:Boolean(record.handShufflePending),
        position:position.toArray(),rotation:rotation.toArray(),targetPosition:targetPosition.toArray(),targetRotation:targetRotation.toArray(),screen,bounds};
    })};
  };
  try{
    for(const mode of [0,5]){
      let wall=1000;rendered=null;draws=0;
      const clock=createDuelPresentationClock({now:()=>wall});clock.setSpeed(1.5);
      const scene=mountDuelScene(host,{playerId:'A',antialias:mode,presentationClock:clock,onError:error=>errors.push(String(error))});
      try{
        scene.update({...stages[0],antialias:mode});await scene.ready;await frame();
        // Keep overlapping native snapshots; settling each stage separately
        // would hide the stale hand cache that this real-core sequence found.
        for(const state of stages.slice(1)){scene.update({...state,antialias:mode});wall+=16;await frame();}
        for(let flush=0;flush<120&&scene.pendingPresentationDuration;flush++){wall+=100;await frame();}
        if(scene.pendingPresentationDuration)throw new Error('The native Melody/Alternative sequence did not finish on the real renderer');
        const settledDraws=draws;await frame();await frame();
        if(!rendered||draws<=settledDraws)throw new Error('The final native card poses were never drawn to the real GPU');
        results.push({mode,pending:scene.pendingPresentationDuration,draws:draws-settledDraws,...rendered});
      }finally{scene.dispose();clock.dispose();}
    }
    if(errors.length)throw new Error(errors.join('; '));return results;
  }finally{THREE.Scene.prototype.onAfterRender=original;}
};
</script></body></html>`;

test('real WebGL scene rendering and context recovery',{timeout:60000},async t=>{
  assert.equal(typeof WebSocket,'function','Real WebGL regressions require Node.js 22+');
  const deadline=Date.now()+55000;
  const available=()=>{if(t.signal.aborted)throw new Error('The scene measurement was aborted');if(Date.now()>=deadline)throw new Error('The scene measurement deadline expired');};
  const server=http.createServer((request,response)=>{
    const name=new URL(request.url,'http://localhost').pathname;
    if(name==='/context.html'){response.setHeader('Content-Type','text/html');response.end(fixture);return;}
    if(name==='/native-melody-summon-scene.json'){response.setHeader('Content-Type','application/json');fs.createReadStream(melodyFixture).pipe(response);return;}
    const target=path.resolve(client,'.'+name);
    if(!target.startsWith(client)||!fs.existsSync(target)||!fs.statSync(target).isFile()){response.writeHead(404);response.end();return;}
    const types={'.js':'text/javascript','.json':'application/json','.bin':'application/octet-stream','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.woff2':'font/woff2'};
    response.setHeader('Content-Type',types[path.extname(target)]||'application/octet-stream');fs.createReadStream(target).pipe(response);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-scene-webgl-'));
  const started=performance.now(),lifecycle=[];
  // Failure diagnostics stay in memory and contain no IDs, paths or pixels.
  const record=event=>lifecycle.push({event,ms:Math.round((performance.now()-started)*1000)/1000});
  let child,closed,didClose=false,exited=false,socket,startupError,measurementError;const pending=new Map();let nextId=0;
  const abort=()=>{for(const request of pending.values()){clearTimeout(request.timer);request.reject(new Error('The scene measurement was aborted'));}pending.clear();};
  t.signal.addEventListener('abort',abort,{once:true});
  try{
    child=spawn(findChromium(),['--headless=new','--disable-extensions','--disable-background-networking','--no-first-run','--no-default-browser-check',
      '--use-angle=swiftshader','--enable-unsafe-swiftshader','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',
      `--user-data-dir=${profile}`,...(process.getuid?.()===0?['--no-sandbox']:[]),'about:blank'],
      // Measurements use CDP. Ignoring output avoids inherited helper
      // descriptors holding Node pipes open after this browser has exited.
      {detached:process.platform!=='win32',stdio:'ignore'});
    child.once('error',error=>{startupError=error;});
    child.once('spawn',()=>record('spawn'));
    child.once('exit',()=>{exited=true;record('exit');});
    closed=new Promise(resolve=>child.once('close',()=>{didClose=true;record('close');resolve();}));
    const portFile=path.join(profile,'DevToolsActivePort');
    for(let i=0;i<400&&!fs.existsSync(portFile);i++){available();if(startupError)throw startupError;if(exited)throw new Error('Test Chromium exited before opening its debugger');await delay(25);}
    assert.ok(fs.existsSync(portFile),'Test Chromium must start its local debugger');
    const port=Number(fs.readFileSync(portFile,'utf8').split('\n')[0]);
    const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`,{signal:t.signal})).json();
    const page=targets.find(target=>target.type==='page');assert.ok(page);
    socket=new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('Chromium debugger connection timed out')),Math.max(1,Math.min(3000,deadline-Date.now())));
      socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
      socket.addEventListener('error',()=>{clearTimeout(timer);reject(new Error('Chromium debugger connection failed'));},{once:true});
    });
    socket.addEventListener('message',event=>{
      const result=JSON.parse(event.data),request=pending.get(result.id);if(!request)return;
      pending.delete(result.id);clearTimeout(request.timer);result.error?request.reject(new Error(result.error.message)):request.resolve(result.result);
    });
    const call=(method,params={})=>new Promise((resolve,reject)=>{
      available();const id=++nextId,timer=setTimeout(()=>{pending.delete(id);reject(new Error('Chromium scene measurement timed out'));},Math.max(1,Math.min(40000,deadline-Date.now())));
      pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));
    });
    await call('Page.navigate',{url:`http://127.0.0.1:${server.address().port}/context.html`});
    let ready=false;
    for(let i=0;i<200&&!ready;i++){
      const result=await call('Runtime.evaluate',{expression:"typeof window.testContextRecovery === 'function'",returnByValue:true});
      ready=result.result?.value===true;if(!ready)await delay(25);
    }
    assert.ok(ready,'The isolated scene fixture must finish importing');
    await t.test('loss rebuilds TAA and releases input only after rendering the newest state',async()=>{
      const measured=await call('Runtime.evaluate',{expression:'window.testContextRecovery()',awaitPromise:true,returnByValue:true});
      assert.ok(!measured.exceptionDetails,measured.exceptionDetails?.exception?.description||'The real scene must recover its GPU context');
      assert.deepEqual(measured.result.value,{webgl2:true,taa:true,blockedUntilFrame:true,recovered:true,latestLifePoints:6500,changes:[true,false]});
    });
    await t.test('set-card affordances preserve the native sleeve pixels in both views with AA disabled and TAA',async()=>{
      const measured=await call('Runtime.evaluate',{expression:'window.testAffordanceRendering()',awaitPromise:true,returnByValue:true});
      assert.ok(!measured.exceptionDetails,measured.exceptionDetails?.exception?.description||'Native affordances must not bleed through the card back');
      assert.equal(measured.result.value.length,4);
      for(const result of measured.result.value){
        assert.ok(result.samples>1000,'A real, nonempty card interior must be compared');
        assert.equal(result.textured,true,'The GPU must actually display the patterned card back');
        assert.ok(result.outsideChanged>100,'The native highlight must actually change exterior pixels: '+JSON.stringify(result));
        assert.equal(result.cards,1,'Highlighting must retain a single physical card');
        assert.equal(result.changed,0,'Highlighting changed opaque card-back pixels: '+JSON.stringify(result));
      }
    });
    await t.test('hand shuffles render native fan and two-sided sleeves in both views with AA disabled and TAA',async()=>{
      const measured=await call('Runtime.evaluate',{expression:'window.testShuffleRendering()',awaitPromise:true,returnByValue:true});
      assert.ok(!measured.exceptionDetails,measured.exceptionDetails?.exception?.description||'Native hand shuffles must render usable GPU frames');
      const THREE=await import('../../../clients/web/lib/three/three.module.min.js'),deg=Math.PI/180;
      assert.equal(measured.result.value.length,44);
      const affordances=measured.result.value.filter(result=>result.affordance).map(result=>result.affordance);
      assert.equal(affordances.length,4);
      for(const result of affordances){assert.equal(result.visible,true);assert.ok(result.samples>=70);assert.equal(result.interiorChanged,0,'Known shuffle-back availability changed opaque sleeve pixels: '+JSON.stringify(result));assert.ok(result.exteriorChanged>0,'The known shuffle-back highlight must actually appear outside its sleeve: '+JSON.stringify(result));}
      for(const result of measured.result.value)for(const card of result.cards){
        const near=card.owner===result.viewer,elapsed=result.elapsed<0?0:Math.max(0,Math.min(300,result.elapsed-(card.owner?300:0))),
          progress=1-(1-Math.min(1,(elapsed<150?elapsed:elapsed-150)/150))**2,fan=elapsed<150?1-progress:progress,
          x=(card.sequence-1)*(near?4:-4),yaw=-x*(Math.abs(x)*-.006+1.2)*(near?1:-1),
          turn=card.known?(elapsed<150?180*progress:180*(1-progress)):180,
          expected=new THREE.Quaternion().setFromEuler(new THREE.Euler((near?20:-20)*deg,near?0:Math.PI,0,'YXZ'))
            .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0,yaw*fan*deg,-10*fan*deg,'XYZ')))
            .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),turn*deg));
        assert.ok(new THREE.Quaternion(...card.rotation).angleTo(expected)<1e-6,'Rendered shuffle diverged from native Euler/Turn: '+JSON.stringify(result));
        if(!card.known){
          assert.equal(card.frontFacing,false,'An unknown hand card exposed its front geometry during shuffle');
          if(card.sequence===1){assert.ok(card.samples>=70,'The native hand must remain in the actual viewport');assert.ok(card.textureRange>100,'The actual visible sleeve must contain loaded patterned pixels: '+JSON.stringify({mode:result.mode,viewer:result.viewer,elapsed:result.elapsed,card}));}
        }
      }
    });
    await t.test('native Melody searches and Alternative summons reach the drawn field and final hand poses with AA disabled and TAA',async()=>{
      const measured=await call('Runtime.evaluate',{expression:'window.testMelodySummonRendering()',awaitPromise:true,returnByValue:true});
      assert.ok(!measured.exceptionDetails,measured.exceptionDetails?.exception?.description||'The native search and summon must finish with usable drawn card poses');
      const THREE=await import('../../../clients/web/lib/three/three.module.min.js');
      assert.equal(measured.result.value.length,2);
      for(const result of measured.result.value){
        assert.equal(result.pending,0);assert.ok(result.draws>0,'The final authoritative poses must reach a real GPU frame');
        assert.equal(result.ghosts,0,'No travelling card survives the native sequence');
        assert.equal(result.cards.length,5);
        const monster=result.cards.filter(card=>card.zone==='monster').sort((a,b)=>a.sequence-b.sequence),
          hand=result.cards.filter(card=>card.zone==='hand').sort((a,b)=>a.sequence-b.sequence);
        assert.deepEqual(monster.map(card=>[card.code,card.sequence]),[[8240199,0],[38517737,1]]);
        assert.deepEqual(hand.map(card=>[card.code,card.sequence,card.count]),[[14558127,0,3],[89631139,1,3],[48800175,2,3]]);
        for(const card of result.cards){
          const context='Rendered native pose: '+JSON.stringify({mode:result.mode,card});
          assert.equal(card.visible,true,context);assert.equal(card.hidden,false,context);assert.equal(card.handPending,false,context);
          assert.ok(new THREE.Vector3(...card.position).distanceTo(new THREE.Vector3(...card.targetPosition))<1e-6,context);
          assert.ok(new THREE.Quaternion(...card.rotation).angleTo(new THREE.Quaternion(...card.targetRotation))<1e-6,context);
          assert.ok(card.screen.ndc.every(Number.isFinite)&&card.screen.ndc.every(value=>value>-1&&value<1),'The physical card centre must remain inside the drawn viewport: '+context);
          assert.ok(Math.min(card.bounds.right,result.width)-Math.max(card.bounds.left,0)>16&&Math.min(card.bounds.bottom,result.height)-Math.max(card.bounds.top,0)>16,'The physical card polygon must retain visible area in the drawn canvas: '+context);
        }
        const handTop=Math.min(...hand.map(card=>card.bounds.top));
        for(const card of monster)assert.ok(card.bounds.bottom<handTop-8,'The summoned monster must occupy the field above the final hand region: '+JSON.stringify({mode:result.mode,card,handTop}));
      }
    });
    record('measurements-complete');
  }catch(error){measurementError=error;throw error;
  }finally{
    t.signal.removeEventListener('abort',abort);
    for(const request of pending.values())clearTimeout(request.timer);pending.clear();
    let ownershipError;
    try{closeOwnedCrashpad(child,()=>exited||child.exitCode!=null||child.signalCode!=null,record);}catch(error){ownershipError=error;}
    try{socket?.close();}catch{}
    try{await reclaimChromium(child,closed,()=>didClose,()=>exited||child.exitCode!=null||child.signalCode!=null,record,lifecycle);}
    catch(error){const errors=[measurementError,ownershipError,error].filter(Boolean);if(errors.length>1)throw new AggregateError(errors,'Scene measurement and browser cleanup failed');throw error;}
    finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));fs.rmSync(profile,{recursive:true,force:true});}
    if(ownershipError)throw measurementError?new AggregateError([measurementError,ownershipError],'Scene measurement and browser ownership validation failed'):ownershipError;
    t.diagnostic('Owned browser teardown: '+JSON.stringify(lifecycle));
  }
});
