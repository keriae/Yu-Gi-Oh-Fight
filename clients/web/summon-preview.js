/* Plays the original mac client's Spine skeleton and animation, locally.
   The versioned Spine runtime and its original license are in lib/spine. */
import {createClientFrameLoop} from './client-frame-loop.js';
import {publicResourceURL} from './resource-cache.js';
import {createCachedSpineDownloader} from './resource-spine.js';
const runtime = import("./lib/spine/spine-player.mjs");
let stylesheetLoaded = false;

function assetURL(path) {
  if (!path || typeof path !== "string") throw new Error("召唤演出资源路径缺失。");
  return path.startsWith("/") ? path : "/" + path;
}

// ScreenEffect's fixed camera and the bound SkeletonAnimation's complete
// Transform chain define the native framing. Fitting the animation bounds
// cancels the original root-scale motion and crops large summon poses.
export function nativeSummonViewport(item, width, height) {
  const view=item?.native_view,scale=view?.scale,camera=view?.camera_position;
  if(!view||scale?.length<2||!scale?.every(value=>Number.isFinite(value)&&value>0)||!camera)return null;
  const aspect=Number(width)>0&&Number(height)>0?Number(width)/Number(height):16/9,
    distance=Math.abs(Number(view.z||0)-Number(camera.z)),
    worldHeight=view.orthographic?2*Number(view.orthographic_size):2*distance*Math.tan(Number(view.field_of_view)*Math.PI/360),
    worldWidth=worldHeight*aspect;
  if(!(worldHeight>0)||!Number.isFinite(worldHeight))return null;
  const position=view.position||[0,0];
  return {x:(Number(camera.x||0)-position[0]-worldWidth/2)/scale[0],
    y:(Number(camera.y||0)-position[1]-worldHeight/2)/scale[1],width:worldWidth/scale[0],height:worldHeight/scale[1],
    padLeft:0,padRight:0,padTop:0,padBottom:0};
}

export function nativeCutinCard(item, card={}) {
  // CutinViewer resolves CardsManager.Get(code), so its bar shows original
  // printed parameters rather than temporary field ATK/level modifiers.
  const printed=item.native_card||card,type=Number(printed.type)||0,link=Boolean(type&0x4000000),rank=Boolean(type&0x800000),
    level=Math.max(0,Math.min(13,Number(printed.level)||0)),stat=value=>Number(value)<0?'?':String(Number(value)||0);
  const attribute=[32,16,1,2,4,8].find(value=>(Number(printed.attribute)||0)&value)||64;
  return {name:printed.name||item.name||card.name||'卡片',attribute,
    icon:link?'link':rank?'rank':'level',level:link?Number(printed.link)||level:level,
    parameters:`ATK ${stat(printed.atk)}${link?'':`  DEF ${stat(printed.def)}`}`};
}

// Recorded_3 / Recorded (1)_1: native SpriteRenderer alpha keys at
// 0, .13333334, 1.5 and 1.60000002 seconds with zero-tangent cubic ramps.
export function nativeCutinBackdropOpacity(time) {
  const smooth=value=>{const t=Math.max(0,Math.min(1,value));return t*t*(3-2*t);};
  return smooth(Number(time)/(.13333334))*(1-smooth((Number(time)-1.5)/.10000002));
}

function nativeCutinLayers(stage,item,options) {
  if(!options.duelCard)return null;
  const doc=stage.ownerDocument||document,card=nativeCutinCard(item,options.duelCard),images=[],root=doc.createElement('div');
  root.className='native-cutin-layers';root.hidden=true;
  const image=(className,path)=>{const node=doc.createElement('img');node.className=className;node.alt='';node.src=publicResourceURL(path);images.push(node);return node;},
    side=Number(options.player)===Number(options.viewerSide||0)?'near':'far',
    background=doc.createElement('div'),name=doc.createElement('div'),parameters=doc.createElement('div'),icons=doc.createElement('div');
  background.className='native-cutin-back';background.appendChild(image('native-cutin-attribute',`/assets/mac-cutins/common/attribute-${card.attribute}.png`));
  name.className=`native-cutin-name ${side}`;name.appendChild(image('native-cutin-name-sprite',`/assets/mac-cutins/common/tex_NameBg_${side}.png`));
  const text=doc.createElement('span');text.textContent=card.name;name.appendChild(text);
  parameters.className='native-cutin-parameters';parameters.appendChild(image('native-cutin-status-sprite',`/assets/mac-cutins/common/tex_StatusBg_${side}.png`));
  const stats=doc.createElement('span');stats.textContent=card.parameters;parameters.appendChild(stats);
  icons.className=`native-cutin-icons ${card.icon}`;
  if(card.icon==='link'){
    icons.appendChild(image('native-cutin-link',`/assets/mac-card-templates/link${Math.min(6,Math.max(1,card.level))}.png`));
  } else for(let index=0;index<card.level;index++)icons.appendChild(image('native-cutin-star',`/assets/mac-cutins/common/${card.icon==='rank'?'tex_IconRank':'tex_IconLv'}.png`));
  root.append(background,name,parameters,icons);stage.appendChild(root);
  return {root,ready:Promise.allSettled(images.map(node=>node.decode?.()||Promise.resolve())),
    update(time){if(background.style)background.style.opacity=String(nativeCutinBackdropOpacity(time));},
    resize(height){stage.style?.setProperty?.('--cutin-unit',`${height/(20*Math.tan(Math.PI/12))}px`);}};
}

export function mountSummonPreview(host, item, options = {}) {
  if (!(host instanceof HTMLElement)) throw new Error("召唤演出容器不可用。");
  if (!stylesheetLoaded) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/lib/spine/spine-player.css";
    document.head.appendChild(link);
    stylesheetLoaded = true;
  }
  let disposed = false, player = null, paused = options.autoplay === false, observer = null;
  const seek=(instance,time)=>{
    const track=instance.animationState?.getCurrent?.(0);
    if(track)track.trackTime=Math.max(0,Number(time)||0);
    // drawFrame deliberately skips animationState.apply while paused. A seek
    // must apply its pose explicitly, including the native first-frame alpha.
    instance.animationState?.apply?.(instance.skeleton);
    instance.skeleton?.updateWorldTransform?.(2);
    layers?.update(track?.trackTime||0);
  };
  const resetAnimation=(instance,loop,time=0)=>{
    instance.animationState?.clearTracks?.();instance.skeleton?.setToSetupPose?.();
    instance.setAnimation(item.animation||"animation_kde",loop);seek(instance,time);
    instance.time?.update?.();
  };
  const frames = createClientFrameLoop(({reset}) => {
    if (reset) player.time?.update?.();
    player.drawFrame(false);
    layers?.update(player.animationState?.getCurrent?.(0)?.trackTime||0);
  }, {frameLimit:options.frameLimit ?? 60,requestAnimationFrame:options.requestAnimationFrame,cancelAnimationFrame:options.cancelAnimationFrame,
    document:host.ownerDocument,autoStart:false,enabled:()=>!!player&&!paused});
  const stage = document.createElement("div");
  stage.className = "summon-preview-stage";
  stage.dataset.state = "loading";
  stage.setAttribute("aria-label", `${item.name || "卡片"}召唤演出`);
  const viewport = document.createElement("div");
  viewport.className = "summon-preview-player";
  const status = document.createElement("div");
  status.className = "summon-preview-status";
  status.textContent = "正在载入召唤演出…";
  status.setAttribute("role", "status");
  const controls = document.createElement("div");
  controls.className = "summon-preview-controls";
  controls.hidden = options.controls === false;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.textContent = "暂停";
  toggle.disabled = true;
  const replay = document.createElement("button");
  replay.type = "button";
  replay.textContent = "重新播放";
  replay.disabled = true;
  controls.append(toggle, replay);
  stage.append(viewport, status, controls);
  host.replaceChildren(stage);
  const layers=nativeCutinLayers(stage,item,options);
  layers?.resize(viewport.clientHeight||host.clientHeight||720);
  toggle.onclick = () => {
    if (!player) return;
    paused = !paused;
    if (paused) player.pause(); else player.play();
    frames.refresh();
    toggle.textContent = paused ? "继续播放" : "暂停";
  };
  replay.onclick = () => {
    if (!player) return;
    resetAnimation(player,true);
    player.play(); paused = false; toggle.textContent = "暂停";
    frames.refresh();
  };
  const ready = runtime.then(spine => {
    const {SpinePlayer}=spine;
    if (disposed || !host.isConnected) return null;
    return new Promise((resolve) => {
      const nativeViewport=()=>options.duelCard?nativeSummonViewport(item,viewport.clientWidth||host.clientWidth,viewport.clientHeight||host.clientHeight):null;
      player = new SpinePlayer(viewport, {
        downloader:createCachedSpineDownloader(spine),
        skeleton: assetURL(item.skeleton || item.json), atlas: assetURL(item.atlas),
        animation: item.animation || "animation_kde", animations: [item.animation || "animation_kde"],
        premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: false,defaultMix:0,
        backgroundColor: "00000000", showControls: false, showLoading: false,
        interactive: false, viewport: nativeViewport()||{ padLeft: "8%", padRight: "8%", padTop: "8%", padBottom: "8%" },
        success(instance) {
          instance.stopRendering?.();
          // SpinePlayer.loadSkeleton invokes success before its final play().
          // Initialize in the next microtask so that native auto-play cannot
          // overwrite a paused preview or consume its first animation frames.
          Promise.resolve().then(()=>{
            if (disposed) { instance.dispose(); resolve(null); return; }
            if (options.autoplay === false) {
              resetAnimation(instance,options.loop===true,options.previewTime);
              instance.pause();
              instance.drawFrame?.(false);
            } else if (options.loop === false) {
              resetAnimation(instance,false);
            }
            status.hidden = true;
            stage.dataset.state = "ready";
            toggle.disabled = replay.disabled = false;
            const Observer = options.ResizeObserver || globalThis.ResizeObserver;
            observer = Observer ? new Observer(() => {
              if(disposed)return;
              const next=nativeViewport();
              layers?.resize(viewport.clientHeight||host.clientHeight||720);
              if(next){
                Object.assign(instance.config.viewport,next);
                // setViewport changes camera bounds, not the animation track.
                instance.setViewport(item.animation||"animation_kde");
                instance.previousViewport=instance.currentViewport;
              }
              instance.drawFrame(false);
            }) : null;
            observer?.observe(viewport); frames.start();
            Promise.resolve(layers?.ready).then(()=>{if(layers&&!disposed)layers.root.hidden=false;resolve(disposed?null:instance);});
          }).catch(error=>{
            if(!disposed){status.textContent='召唤演出无法播放：'+error.message;stage.dataset.state='error';}
            resolve(null);
          });
        },
        error(instance, message) {
          if (!disposed) {
            status.textContent = "召唤演出无法播放：" + message;
            stage.dataset.state = "error";
            toggle.disabled = replay.disabled = true;
          }
          resolve(null);
        },
      });
    });
  }).catch((error) => {
    if (!disposed) { status.textContent = "召唤演出无法播放：" + error.message; stage.dataset.state = "error"; }
    return null;
  });
  return {
    ready,
    play({loop = options.loop !== false, time = 0} = {}) {
      if (!player || disposed) return false;
      resetAnimation(player,loop,time);
      player.play(); paused = false;
      frames.refresh();
      return true;
    },
    pause(time) {
      if (!player || disposed) return false;
      player.pause(); paused = true;
      frames.refresh();
      if (Number.isFinite(time)) {
        seek(player,time);
        player.drawFrame?.(false);
      }
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true; frames.dispose(); observer?.disconnect(); player?.dispose(); player = null;
      toggle.onclick = replay.onclick = null;
      stage.remove();
    },
  };
}
