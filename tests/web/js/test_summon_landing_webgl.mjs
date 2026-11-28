/** Render native landing, chain and card effects on WebGL2 with full card images. */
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
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-summon-chromium-')),
    child=spawn(findChromium(),['--headless=new','--disable-extensions','--disable-background-networking','--no-first-run','--no-default-browser-check',
      '--use-angle=swiftshader','--enable-unsafe-swiftshader','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',
      `--user-data-dir=${profile}`,...(process.getuid?.()===0?['--no-sandbox']:[]),'about:blank'],
      // Native Chromium helpers inherit stdout/stderr. Keeping them ignored
      // avoids stranding Node output pipes after the owned browser exits.
      {detached:process.platform!=='win32',stdio:'ignore'}),pending=new Map(),deadline=Date.now()+35000;
  let socket,startupError,nextId=0,exited=false;child.once('error',error=>{startupError=error;});
  const closed=new Promise(resolve=>child.once('close',()=>{exited=true;resolve();}));
  const check=()=>{if(signal.aborted)throw new Error('Summon GPU test was aborted');if(Date.now()>deadline)throw new Error('Summon GPU test exceeded its deadline');};
  try {
    const portFile=path.join(profile,'DevToolsActivePort');
    while(!fs.existsSync(portFile)){check();if(startupError)throw startupError;if(exited)throw new Error('Test Chromium exited before opening its debugger');await delay(25);}
    const port=Number(fs.readFileSync(portFile,'utf8').split('\n')[0]),targets=await(await fetch(`http://127.0.0.1:${port}/json/list`,{signal})).json();
    socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',()=>reject(new Error('Test Chromium debugger failed')),{once:true});});
    socket.addEventListener('message',event=>{const value=JSON.parse(event.data),request=pending.get(value.id);if(!request)return;pending.delete(value.id);clearTimeout(request.timer);value.error?request.reject(new Error(value.error.message)):request.resolve(value.result);});
    const call=(method,params={})=>new Promise((resolve,reject)=>{check();const id=++nextId,timer=setTimeout(()=>{pending.delete(id);reject(new Error('Summon GPU debugger timed out'));},Math.max(1,deadline-Date.now()));pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});
    await call('Page.navigate',{url});
    while(true) {
      const value=await call('Runtime.evaluate',{expression:"document.getElementById('summon-gpu')?.textContent||''",returnByValue:true});
      if(value.result?.value)return JSON.parse(value.result.value);check();await delay(25);
    }
  } finally {
    for(const request of pending.values()){clearTimeout(request.timer);request.reject(new Error('Summon GPU browser was closed'));}pending.clear();socket?.close();
    // The CDP browser is kept alive until cleanup, preserving ownership of
    // this detached process group; never signal a leader which has exited.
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
const fixture=`<!doctype html><html><body><div id="field" style="width:640px;height:360px"></div><pre id="summon-gpu"></pre><script type="module">
import * as THREE from '/lib/three/three.module.min.js';
import {mountDuelScene} from '/duel-scene.js';
import {createNativePileTimeline} from '/native-pile-timeline.js';
import {NATIVE_PILE_TIMELINE} from '/assets/mac-duel-effects/pile-timeline-data.js';
import {nativeAttackImpactSpec,createNativeAttackImpact} from '/native-attack-impact.js';
import {configureNativeSummonMaterial} from '/native-summon-material.js';
import {configureNativeSummonTexture} from '/native-summon-texture.js';
import {nativeChainPlaybackDuration} from '/native-chain-resolve.js';
import {NATIVE_SUMMON_LANDING} from '/assets/mac-duel-effects/summon-landing-data.js';
const output=document.querySelector('#summon-gpu'),errors=[],results=[],callbacks=new Map();let clock=0,id=0;
const loadedCards=new Map(),textureURLs=new WeakMap(),hookedMeshes=new WeakSet();let measuredCase=null,duelRenderer=null,cardAnchor=null;
const originalTextureLoad=THREE.TextureLoader.prototype.load,originalSceneBeforeRender=THREE.Scene.prototype.onBeforeRender;
THREE.TextureLoader.prototype.load=function(url,onLoad,onProgress,onError){
  const texture=originalTextureLoad.call(this,url,loaded=>{
    if(url.startsWith('/card-image/'))loadedCards.set(url,{texture:loaded,width:loaded.image.naturalWidth,height:loaded.image.naturalHeight});
    onLoad?.(loaded);
  },onProgress,error=>{if(url.startsWith('/card-image/')||url.startsWith('/card-art/'))errors.push('Card image request failed: '+url);onError?.(error);});
  textureURLs.set(texture,url);return texture;
};
THREE.Scene.prototype.onBeforeRender=function(...args){
  originalSceneBeforeRender?.apply(this,args);
  if(this.children.some(child=>child.userData.kind==='activation-backdrop'))duelRenderer=args[0];
  if(measuredCase&&this.name==='native-chain-resolve-overlay') {
    const root=this.children.find(root=>root.userData.kind==='native-chain-stack'||root.userData.kind==='native-chain-resolve');
    if(root)measuredCase.variant=root.userData.variant;
  }
  this.traverse(mesh=>{
    if(mesh.userData.kind==='card'&&mesh.userData.record.zone==='monster') {
      const target=mesh.userData.record.target;cardAnchor={position:target.position.clone(),rotation:target.quaternion.clone()};
    }
    if(!mesh.isMesh||hookedMeshes.has(mesh))return;hookedMeshes.add(mesh);
    const original=mesh.onBeforeRender;
    mesh.onBeforeRender=function(...args){
      original?.apply(this,args);if(!measuredCase)return;
      const kind=this.userData.kind||'';measuredCase.kinds.set(kind,(measuredCase.kinds.get(kind)||0)+1);
      if(kind==='native-chain-resolve-card'||kind==='native-pile-front') {
        const texture=this.userData.nativeCardImage,url=textureURLs.get(texture)||[...loadedCards].find(([,loaded])=>loaded.texture.image===texture.image)?.[0],loaded=loadedCards.get(url),small=url?.includes('width=352');
        if(!loaded||loaded.texture.image!==texture.image||texture.userData.assetReady!==true||loaded.width!==(small?352:590)||loaded.height!==(small?512:860))
          throw new Error('Native card front did not receive a ready full card image: '+url);
        measuredCase.faces.add(this);measuredCase.cards.add(url);
      }
    };
  });
};
const startCase=()=>{measuredCase={kinds:new Map(),faces:new Set(),cards:new Set(),variant:null};};
const waitFor=async(predicate,message)=>{const end=performance.now()+3000;while(!predicate()){if(performance.now()>end)throw new Error(message);await new Promise(resolve=>setTimeout(resolve,10));}};
const checkGPU=label=>{const gl=scene.canvas.getContext('webgl2'),code=gl?.getError();if(!gl||code!==gl.NO_ERROR||errors.length)throw new Error(label+' (GL '+code+'): '+errors.join('\\n'));};
const requireKind=kind=>{if(!measuredCase.kinds.get(kind))throw new Error('Native mesh was not submitted to WebGL: '+kind);};
let landingShaders=0,ringShaders=0,negateShaders=0;const originalShaderSource=WebGL2RenderingContext.prototype.shaderSource;
WebGL2RenderingContext.prototype.shaderSource=function(shader,source){if(source.includes('vNativeTextureUV'))landingShaders++;if(source.includes('nativeRingProfile'))ringShaders++;if(source.includes('negateUv'))negateShaders++;return originalShaderSource.call(this,shader,source);};
window.requestAnimationFrame=callback=>{callbacks.set(++id,callback);return id;};window.cancelAnimationFrame=key=>callbacks.delete(key);
const tick=time=>{clock=time;const [key,callback]=callbacks.entries().next().value||[];if(callback){callbacks.delete(key);callback(time);}};
const originalError=console.error;console.error=(...args)=>{errors.push(args.map(String).join(' '));originalError(...args);};
const scene=mountDuelScene(document.querySelector('#field'),{playerId:'A',presentationClock:{now:()=>clock},onError:error=>errors.push(error.message)});
const zones=()=>({hand:[],monster:[],spell:[],deck:[],extra:[]}),base={id:'native-summon-gpu-test',turn:1,status:'playing',phase:'主要阶段1',phase_code:4,events:[],animations_enabled:true,board:{viewer_side:0},players:[{id:'A',lp:8000,zones:zones()},{id:'B',lp:8000,zones:zones()}]};
try {
  const fullCard=await new Promise((resolve,reject)=>{const image=new Image();image.onload=()=>resolve(image);image.onerror=()=>reject(new Error('Full-card fixture failed to load'));image.src='/card-image/1';});
  if(fullCard.naturalWidth!==590||fullCard.naturalHeight!==860)throw new Error('Full-card fixture dimensions were lost');
  const audit=document.createElement('canvas');audit.width=590;audit.height=860;const context=audit.getContext('2d');context.drawImage(fullCard,0,0);
  for(const [x,y,rgb] of [[20,20,[88,42,22]],[50,50,[246,205,115]],[100,200,[33,79,187]],[100,750,[255,233,203]]])
    if(context.getImageData(x,y,1,1).data.slice(0,3).some((value,index)=>value!==rgb[index]))throw new Error('Full-card fixture lost its frame, name, art or effect text region');
  const textures=await fetch('/assets/mac-duel-effects/summon-landing-manifest.json').then(response=>response.json());
  await Promise.all(textures.items.map(item=>new Promise((resolve,reject)=>{const image=new Image();image.onload=resolve;image.onerror=()=>reject(new Error('Native landing texture failed to load'));image.src='/assets/mac-duel-effects/'+item.path;})));
  await scene.ready;
  const types=[['Special',0],['Fusion',0x40],['Ritual',0x80],['Synchro',0x2000],['Xyz',0x800000],['Link',0x4000000],['Pendulum',0x1000000],['Advance',0],['Hand',0]];
  for(const [family,type] of types)for(const level of family==='Hand'?[4]:[5,8]) {
    scene.update(base,{seek:true});tick(0);
    const at={player:0,location:4,sequence:0},card={code:1,name:'Public GPU fixture',...at,type,level,rank:level,link:level,position:1,atk:1000,def:1000},
      normal=['Hand','Advance'].includes(family),events=[];
    if(!normal&&!['Special','Pendulum'].includes(family))events.push({id:1,type:'move',from:{player:0,location:2,sequence:0},to:{player:0,location:16,sequence:0},reason:8});
    if(family==='Pendulum') {
      base.players[0].zones.spell=[0,4].map(sequence=>({code:2,type:0x1000000,position:1,location:8,sequence}));
      scene.update(base,{seek:true});tick(0);events.push({id:1,type:'targets',native_message:83,targets:[0,4].map(sequence=>({player:0,location:8,sequence}))});
    }
    events.push({id:2,type:'summon',kind:normal?'normal':'special',card,at,position:1});
    const next={...base,events,players:[{...base.players[0],zones:{...base.players[0].zones,monster:[card]}},base.players[1]]};
    scene.update(next);tick(0);
    await new Promise(resolve=>setTimeout(resolve,20));
    if(family==='Pendulum'){tick(1500);tick(1600);tick(1650);}else tick(80);
    const gl=scene.canvas.getContext('webgl2');if(!gl||gl.getError()!==gl.NO_ERROR)throw new Error('Landing emitted a GPU error');
    if(errors.length)throw new Error(errors.join('\\n'));
    results.push({family,level,rendered:true});base.players[0].zones.spell=[];
  }
  const chainAssets=await fetch('/assets/mac-duel-effects/chain-resolve-manifest.json').then(response=>response.json());
  await Promise.all(chainAssets.items.map(item=>new Promise((resolve,reject)=>{const image=new Image();image.onload=resolve;image.onerror=()=>reject(new Error('Native chain texture failed to load'));image.src=item.path;})));
  const activationAssets=await fetch('/assets/mac-duel-effects/card-activation-manifest.json').then(response=>response.json());
  await Promise.all(activationAssets.items.map(item=>new Promise((resolve,reject)=>{const image=new Image();image.onload=resolve;image.onerror=()=>reject(new Error('Native activation/decktop texture failed to load'));image.src=item.path;})));
  const at={player:0,location:4,sequence:0},card={code:1,...at,position:1,atk:1000,def:1000},links=[1,2,3,4].map(number=>({number,controller:number%2,at:{...at,player:number%2},card:{...card,code:number}}));
  for(const number of [2,3,4]) {
    scene.update(base,{seek:true});tick(0);startCase();
    scene.update({...base,events:[{id:1,type:'chain_chained',number,at,card,links:links.slice(0,number)}]});tick(0);
    await waitFor(()=>links.slice(0,number).every(link=>loadedCards.has('/card-image/'+link.card.code+'?width=352')),'Native stack card textures did not load');tick(nativeChainPlaybackDuration(1000));
    checkGPU('Stack GPU render failed');requireKind('native-chain-resolve-card');
    const variant=number===2?'DuelChainStack01':'DuelChainStack02';
    if(measuredCase.variant!==variant||measuredCase.faces.size!==number||measuredCase.cards.size!==number)throw new Error('Stack did not render each ready full card: '+JSON.stringify({number,variant:measuredCase.variant,faces:measuredCase.faces.size,cards:measuredCase.cards.size}));
    results.push({family:'ChainStack',level:number,branch:number<4?'C03':'C04',variant,faces:measuredCase.faces.size,fullCard:true,rendered:true});
  }
  for(const number of [1,2,3]) {
    scene.update(base,{seek:true});tick(0);startCase();
    scene.update({...base,events:[{id:1,type:'chain_resolving',number,chain_count:Math.max(2,number),at,card,links}]});tick(0);
    await new Promise(resolve=>setTimeout(resolve,20));tick(nativeChainPlaybackDuration(500));
    checkGPU('Chain GPU render failed');requireKind('native-chain-resolve-card');
    if(!measuredCase.faces.size)throw new Error('Resolve did not submit ready full card fronts');
    results.push({family:'ChainResolve',level:number,faces:measuredCase.faces.size,fullCard:true,rendered:true});
  }
  scene.update(base,{seek:true});tick(0);startCase();
  scene.update({...base,players:[{...base.players[0],zones:{...base.players[0].zones,monster:[card]}},base.players[1]],events:[{id:1,type:'chain',number:1,at,card}]});tick(0);
  await new Promise(resolve=>setTimeout(resolve,20));tick(300);
  checkGPU('Activation GPU render failed');requireKind('native-effect-active');
  results.push({family:'Activation',level:0,rendered:true});
  scene.update(base,{seek:true});tick(0);startCase();
  const deckAt={player:0,location:1,sequence:0};
  scene.update({...base,players:[{...base.players[0],zones:{...base.players[0].zones,deck:[{...card,...deckAt,code:0,position:8}]}},base.players[1]],events:[{id:1,type:'confirm',native_message:30,player:0,count:1,cards:[{index:0,at:deckAt,card:{...card,...deckAt,position:8}}]}]});tick(0);
  await new Promise(resolve=>setTimeout(resolve,20));tick(250);tick(400);
  checkGPU('Decktop GPU render failed');requireKind('native-deck-confirm-flash');requireKind('presentation-card');
  results.push({family:'DeckTopConfirm',level:0,fullCard:true,rendered:true});
  scene.update(base,{seek:true});tick(0);
  scene.update({...base,players:[{...base.players[0],zones:{...base.players[0].zones,monster:[card]}},base.players[1]],events:[{id:1,type:'chain_negated',number:1,at,card}]});tick(0);
  await new Promise(resolve=>setTimeout(resolve,20));tick(100);tick(600);
  if(negateShaders<2||errors.length)throw new Error('Both native negate particle shaders must compile: '+errors.join('\\n'));
  results.push({family:'Negation',level:0,rendered:true});
  scene.update(base,{seek:true});tick(0);
  scene.update({...base,events:[{id:1,type:'set',at:{player:0,location:8,sequence:0}}]});tick(0);
  await new Promise(resolve=>setTimeout(resolve,20));tick(300);
  if(errors.length)throw new Error('Native set particles must compile: '+errors.join('\\n'));
  results.push({family:'Set',level:0,rendered:true});
  if(!landingShaders||!ringShaders)throw new Error('The original native ring and mapped texture programs must compile');
  // Check the original shader outputs on the GPU independently of field
  // blending: rings have a transparent centre, dots fill it, and the native
  // black backing darkens rather than emitting a substitute bright circle.
  const shaderScene=new THREE.Scene(),shaderCamera=new THREE.OrthographicCamera(-1,1,1,-1,.1,10),
    shaderTarget=new THREE.WebGLRenderTarget(101,101),shaderPreviousTarget=duelRenderer.getRenderTarget(),
    shaderPreviousClear=duelRenderer.getClearColor(new THREE.Color()),shaderPreviousAlpha=duelRenderer.getClearAlpha(),
    shaderPreviousAutoClear=duelRenderer.autoClear;
  shaderCamera.position.z=2;
  try {
    duelRenderer.setRenderTarget(shaderTarget);duelRenderer.setClearColor(0x000000,0);duelRenderer.autoClear=true;
    for(const [variant,particle,expected] of [['Advance_s1','RING',[0,0,0,0]],['Xyz_s1','ring_dot_small',[255,255,255,102]],['Pendulum_s1','BK',[0,0,0,102]]]) {
      const layer=NATIVE_SUMMON_LANDING.categories[variant].find(layer=>layer.name===particle),
        material=new THREE.MeshBasicMaterial({transparent:true,blending:THREE.NoBlending,depthTest:false,depthWrite:false}),
        geometry=new THREE.PlaneGeometry(2,2),mesh=new THREE.Mesh(geometry,material),pixel=new Uint8Array(4);
      if(!configureNativeSummonMaterial(material,layer))throw new Error('Original native shader is unsupported: '+variant+'/'+particle);
      material.color.setRGB(.25,.5,.75);material.opacity=.4;shaderScene.add(mesh);
      try {
        duelRenderer.render(shaderScene,shaderCamera);duelRenderer.readRenderTargetPixels(shaderTarget,50,50,1,1,pixel);
        if(pixel.some((value,index)=>Math.abs(value-expected[index])>2))throw new Error('Native centre pixel changed: '+variant+'/'+particle+' '+Array.from(pixel));
        if(particle==='RING') {
          duelRenderer.readRenderTargetPixels(shaderTarget,85,50,1,1,pixel);
          if(!pixel[0]||!pixel[1]||!pixel[2]||!pixel[3])throw new Error('The original ring annulus did not rasterize');
        }
        checkGPU('Native summon fragment GPU failure');results.push({family:'SummonShader',variant,particle,rendered:true,rasterized:true});
      }finally{shaderScene.remove(mesh);geometry.dispose();material.dispose();}
    }
    // A controlled texel isolates the fragment math: C_ParticleAdd doubles
    // the .5 tint, ParticleColorTexture ignores that saved tint, and URP uses
    // its original white BaseColor. All three must preserve raw COLOR0 once.
    for(const [variant,particle] of [['Set','Particle_afterglow_02'],['Pendulum_s1','Rainbow'],['Xyz_s1','Star_01']]) {
      const layer=NATIVE_SUMMON_LANDING.categories[variant].find(layer=>layer.name===particle),
        texture=new THREE.DataTexture(new Uint8Array([64,128,192,128]),1,1),
        material=new THREE.MeshBasicMaterial({transparent:true,blending:THREE.NoBlending,depthTest:false,depthWrite:false}),
        geometry=new THREE.PlaneGeometry(2,2),mesh=new THREE.Mesh(geometry,material),pixel=new Uint8Array(4);
      texture.colorSpace=THREE.NoColorSpace;texture.needsUpdate=true;texture.userData.assetReady=true;
      const configured=configureNativeSummonTexture(material,layer,{loadTexture:()=>texture});
      if(!configured.supported)throw new Error('Original native texture shader is unsupported: '+variant+'/'+particle);
      configured.update(80,[.25,.5,.75,.4]);shaderScene.add(mesh);
      try {
        duelRenderer.render(shaderScene,shaderCamera);duelRenderer.readRenderTargetPixels(shaderTarget,50,50,1,1,pixel);
        const expected=[16,64,144,51];
        if(pixel.some((value,index)=>Math.abs(value-expected[index])>2))throw new Error('Native texture colour was changed or tinted twice: '+variant+'/'+particle+' '+Array.from(pixel));
        checkGPU('Native texture fragment GPU failure');results.push({family:'SummonShader',variant,particle,rendered:true,rasterized:true});
      }finally{shaderScene.remove(mesh);texture.dispose();geometry.dispose();material.dispose();}
    }
  }finally{
    duelRenderer.setRenderTarget(shaderPreviousTarget);duelRenderer.setClearColor(shaderPreviousClear,shaderPreviousAlpha);
    duelRenderer.autoClear=shaderPreviousAutoClear;shaderTarget.dispose();
  }
  // These twelve directors use the module directly, independently of scene
  // MOVE dispatch. Keep the real duel camera and a captured field card anchor.
  scene.update(base,{seek:true});tick(0);
  if(!duelRenderer||!cardAnchor)throw new Error('Native pile test needs the rendered duel camera and card anchor');
  const pileTextures=new Map(),pileLoads=[],pileScene=new THREE.Scene(),pixels=new Uint8Array(scene.canvas.width*scene.canvas.height*4);
  function loadPileTexture(url) {
    if(pileTextures.has(url))return pileTextures.get(url);
    let loadedTexture;
    const pending=new Promise((resolve,reject)=>{
      loadedTexture=new THREE.TextureLoader().load(url,texture=>{
        texture.colorSpace=THREE.SRGBColorSpace;texture.userData.assetReady=true;
        if(!texture.image.naturalWidth||!texture.image.naturalHeight)reject(new Error('Native pile texture dimensions were lost: '+url));else resolve(texture);
      },undefined,()=>reject(new Error('Native pile texture failed to load: '+url)));
      loadedTexture.userData.assetReady=false;
    });
    pileLoads.push(pending);pileTextures.set(url,loadedTexture);return loadedTexture;
  }
  const originalTarget=duelRenderer.getRenderTarget(),originalAutoClear=duelRenderer.autoClear;
  try {
    duelRenderer.setRenderTarget(null);duelRenderer.autoClear=true;
    for(const [variant,data] of Object.entries(NATIVE_PILE_TIMELINE.variants)) {
      const backURL=variant==='DuelFromGrave01'?'/card-back.svg':'/assets/mac-appearance/sleeve/1070001.png',
        effect=createNativePileTimeline({prefab:variant,card:{code:1},...cardAnchor,loadTexture:loadPileTexture,backURL});
      if(!effect)throw new Error('Native pile variant did not instantiate: '+variant);
      pileScene.add(effect.root);startCase();let rasterized=false;
      try {
        await Promise.all(pileLoads);
        effect.update(100,scene.camera);duelRenderer.compile(pileScene,scene.camera);
        for(const elapsed of [25,100,250,Math.min(450,data.duration-1)]) {
          effect.update(elapsed,scene.camera);duelRenderer.render(pileScene,scene.camera);checkGPU('Native pile draw failed: '+variant+' at '+elapsed);
          const gl=scene.canvas.getContext('webgl2');gl.readPixels(0,0,scene.canvas.width,scene.canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
          rasterized||=pixels.some((value,index)=>index%4!==3&&value>20);checkGPU('Native pile pixel read failed: '+variant+' at '+elapsed);
        }
        for(const kind of ['native-pile-front','native-pile-back','native-pile-static','native-pile-flash'])if(!measuredCase.kinds.get(kind))throw new Error(variant+' did not submit '+kind);
        if(measuredCase.faces.size!==1||measuredCase.cards.size!==1||!rasterized)throw new Error('Native pile did not rasterize its ready full card: '+variant);
        results.push({family:'PileTimeline',variant,faces:1,fullCard:true,loaded:true,rasterized,rendered:true});
      } finally {effect.dispose();}
    }
    const hitScene=new THREE.Scene(),attributes=[[32,'dark'],[1,'earth'],[4,'fire'],[16,'light'],[2,'water'],[8,'wind'],[64,'divine']],
      hits=[...attributes.flatMap(([attribute,name])=>[1000,2500].map(atk=>({event:{to:{}},card:{attribute,atk},side:0,category:name+'-s'+(atk>=2000?2:1)}))),
        {event:{to:{},defender:{atk:3000,position:1}},card:{attribute:4,atk:1000},side:0,category:'guard'},
        ...[0,1].map(side=>({event:{to:null},card:{attribute:4,atk:1000},side,category:side===0?'far':'near'}))];
    for(const {event,card,side,category} of hits) {
      const spec=nativeAttackImpactSpec(event,card,{},side),effect=createNativeAttackImpact(spec,loadPileTexture);
      if(spec.category!==category)throw new Error('Native attack hit category differs from DuelMessage');
      effect.group.position.set(0,5,0);hitScene.add(effect.group);startCase();let rasterized=false,brightFieldContrast=false;
      // Blue-Eyes attacks use Light S2. Alpha-blended BG must survive over
      // the web cloud court; an all-additive hit disappears against white.
      hitScene.background=category==='light-s2'?new THREE.Color(0xffffff):null;
      try {
        await Promise.all(pileLoads);
        for(const elapsed of [100,250,450]) {
          effect.update(elapsed,scene.camera);duelRenderer.render(hitScene,scene.camera);checkGPU('Native attack hit draw failed: '+category);
          const gl=scene.canvas.getContext('webgl2');gl.readPixels(0,0,scene.canvas.width,scene.canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
          rasterized||=pixels.some((value,index)=>index%4!==3&&value>20);checkGPU('Native hit pixel read failed: '+category);
          if(category==='light-s2')brightFieldContrast||=pixels.some((value,index)=>index%4!==3&&value<220);
        }
        requireKind('native-attack-impact-layer');if(!rasterized)throw new Error('Native hit did not rasterize: '+category);
        if(category==='light-s2'&&!brightFieldContrast)throw new Error('Blue-Eyes hit lost its alpha background on a bright field');
        results.push({family:'AttackHit',category,loaded:true,rasterized,brightFieldContrast,rendered:true});
      } finally {effect.dispose();}
    }
  } finally {
    duelRenderer.autoClear=originalAutoClear;duelRenderer.setRenderTarget(originalTarget);
    for(const texture of pileTextures.values())texture.dispose();
  }
  output.textContent=JSON.stringify(results);
}catch(error){output.textContent=JSON.stringify([{error:error.message}]);}
finally{scene.dispose();WebGL2RenderingContext.prototype.shaderSource=originalShaderSource;THREE.TextureLoader.prototype.load=originalTextureLoad;THREE.Scene.prototype.onBeforeRender=originalSceneBeforeRender;}
</script></body></html>`;

const fullCardFixture=code=>`<svg xmlns="http://www.w3.org/2000/svg" width="590" height="860" viewBox="0 0 590 860"><rect width="590" height="860" fill="#582a16"/><rect x="32" y="35" width="526" height="76" fill="#f6cd73"/><text x="50" y="92" font-family="sans-serif" font-size="28">FULL CARD ${code}</text><rect x="60" y="150" width="470" height="360" fill="#214fbb"/><circle cx="295" cy="325" r="100" fill="#64bbff"/><rect x="45" y="555" width="500" height="230" fill="#ffe9cb"/><text x="65" y="600" font-family="sans-serif" font-size="22">[Dragon / Effect]</text><text x="65" y="640" font-family="sans-serif" font-size="18">This complete card includes its effect text.</text><text x="340" y="818" fill="white" font-family="sans-serif" font-size="20">ATK/1000 DEF/1000</text></svg>`;

test('native summon, chain, card, pile and seventeen attribute/guard/direct hits render on WebGL2',{timeout:40000},async t=>{
  const servedCards=new Set();
  const server=http.createServer((request,response)=>{
    const name=new URL(request.url,'http://localhost').pathname;
    if(name==='/landing.html'){response.setHeader('Content-Type','text/html');response.end(fixture);return;}
    if(/^\/card-image\/\d+$/.test(name)){servedCards.add(request.url);response.setHeader('Content-Type','image/svg+xml');const small=new URL(request.url,'http://localhost').searchParams.get('width')==='352';response.end(fullCardFixture(name.split('/').at(-1)).replace('width="590" height="860"',small?'width="352" height="512"':'width="590" height="860"'));return;}
    const target=path.resolve(client,'.'+name);
    if(!target.startsWith(client)||!fs.existsSync(target)||!fs.statSync(target).isFile()){response.writeHead(404);response.end();return;}
    response.setHeader('Content-Type',({'.js':'text/javascript','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.bin':'application/octet-stream','.woff2':'font/woff2'})[path.extname(target)]||'application/octet-stream');
    fs.createReadStream(target).pipe(response);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const measured=await runChromium(`http://127.0.0.1:${server.address().port}/landing.html`,t.signal);
    assert.ok(!measured[0]?.error,measured[0]?.error);assert.equal(measured.length,62);assert.ok(measured.every(item=>item.rendered));
    assert.equal(measured.filter(item=>item.family==='SummonShader'&&item.rasterized).length,6);
    assert.deepEqual([...servedCards].sort(),['/card-image/1','/card-image/1?width=352','/card-image/2?width=352','/card-image/3?width=352','/card-image/4?width=352']);
    assert.deepEqual(measured.filter(item=>item.family==='ChainStack').map(item=>[item.level,item.variant,item.branch,item.faces,item.fullCard]),[
      [2,'DuelChainStack01','C03',2,true],[3,'DuelChainStack02','C03',3,true],[4,'DuelChainStack02','C04',4,true],
    ]);
    const piles=measured.filter(item=>item.family==='PileTimeline');
    assert.deepEqual(piles.map(item=>item.variant).sort(),[
      'DuelFromExclude01','DuelFromGrave01',...[1,2,3,4,5].map(index=>'DuelToExclude0'+index),...[1,2,3,4,5].map(index=>'DuelToGrave0'+index),
    ]);
    assert.ok(piles.every(item=>item.faces===1&&item.fullCard&&item.loaded&&item.rasterized));
    const hits=measured.filter(item=>item.family==='AttackHit');assert.equal(hits.length,17);
    assert.ok(hits.every(item=>item.loaded&&item.rasterized));
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
