/** Original Spine cutins, played in public event order rather than replacing
 * an in-flight summon whenever the next server snapshot arrives. */
import {createDuelPresentationClock} from './duel-presentation-sync.js';
export const NATIVE_CUTIN_DURATION = 1600;

export function mountDuelCutins(host, { loadItems, loadPreview, onError, onStart, onFinish, onBusyChange, presentationClock, frameLimit, scheduled=false, loadTimeoutMs=15000 } = {}) {
  const ownsClock=!presentationClock,clock=presentationClock||createDuelPresentationClock();
  let disposed=false, duelId=null, cursor=0, epoch=0, running=false, workEpoch=null, active=null, timer=null, notifiedBusy=false;
  const queue=[],cancelLoads=new Set();let itemsPromise,loadingEvent=null,enabled=true;
  const items=()=>{
    if(itemsPromise)return itemsPromise;
    let value;try{value=loadItems();}catch(error){value=Promise.reject(error);}
    const request=Promise.resolve(value).catch(error=>{if(itemsPromise===request)itemsPromise=null;throw error;});
    itemsPromise=request;return request;
  };
  const bounded=promise=>new Promise((resolve,reject)=>{
    let deadline,settled=false;
    const finish=(callback,value)=>{if(settled)return;settled=true;clearTimeout(deadline);cancelLoads.delete(cancel);callback(value);},
      cancel=()=>finish(reject,Object.assign(new Error('召唤演出已取消'),{name:'AbortError'}));
    cancelLoads.add(cancel);
    deadline=setTimeout(()=>finish(reject,new Error('召唤演出资源加载超时，继续播放场地动作。')),loadTimeoutMs);
    Promise.resolve(promise).then(value=>finish(resolve,value),error=>finish(reject,error));
  });
  const reportError=error=>{if(!disposed&&error?.name!=='AbortError'){try{onError?.(error);}catch{/* A reporting callback cannot hold the duel. */}}};
  const isBusy=()=>!disposed&&(queue.length>0||active!==null||(running&&workEpoch===epoch));
  function reportBusy(){const busy=isBusy();if(busy!==notifiedBusy){notifiedBusy=busy;try{onBusyChange?.(busy);}catch(error){reportError(error);}}}
  function release(effect,result=false){
    if(!effect)return;
    if(active===effect)active=null;
    try{effect.dispose();}catch(error){reportError(error);}
    finally{effect.resolve?.(result);}
  }
  function clear() {
    epoch++;loadingEvent?.resolve?.(false);loadingEvent=null;for(const event of queue)event.resolve?.(false);queue.length=0;
    if(cancelLoads.size)itemsPromise=null;
    for(const cancel of cancelLoads)cancel();cancelLoads.clear();
    if(timer){clock.clearTimeout(timer.id);timer.resolve();timer=null;}
    release(active);
    reportBusy();
  }
  const wait=(ms)=>new Promise(resolve=>{timer={id:clock.setTimeout(()=>{timer=null;resolve();},ms),resolve};});
  async function drain() {
    if(running||disposed||clock.paused)return;
    running=true;
    workEpoch=epoch;reportBusy();
    try {
      while(queue.length&&!disposed&&!clock.paused) {
        const event=queue.shift(), serial=epoch;
        loadingEvent=event;
        workEpoch=serial;reportBusy();
        let effect;
        try {
          const roster=await bounded(items());
          if(serial!==epoch){event.resolve?.(false);continue;}
          const item=roster.find(item=>Number(item.code)===event.card.code||item.native_aliases?.includes(event.card.code));
          if(!item){event.resolve?.(false);continue;}
          const {mountSummonPreview}=await bounded(loadPreview?.()||import("./summon-preview.js"));
          if(serial!==epoch||disposed||!host.isConnected){event.resolve?.(false);continue;}
          const layer=(host.ownerDocument||document).createElement("div");layer.className="native-summon-overlay";
          layer.dataset.eventId=String(event.id);host.appendChild(layer);
          let released=false,preview;
          effect={player:null,resolve:event.resolve,dispose(){if(released)return;released=true;try{preview?.dispose();}finally{layer.remove();}}};active=effect;
          preview=mountSummonPreview(layer,item,{frameLimit,controls:false,autoplay:false,loop:false,previewTime:0,duelCard:event.card,player:event.player??event.at?.player,viewerSide:event.viewerSide});
          const player=await bounded(preview.ready);
          if(!player||serial!==epoch||disposed){release(effect);continue;}
          effect.player=player;player.speed=clock.speed;
          onStart?.(event,item);
          if(preview.play)preview.play({loop:false,time:0});
          else {player.setAnimation(item.animation||"animation_kde",false);player.play();}
          // CutinViewer.Play waits CUTIN_PLAY_TIME, even when the bound Spine
          // timeline contains a longer tail. No extra web-only 300ms pause.
          await wait(NATIVE_CUTIN_DURATION);
          release(effect,serial===epoch);
          if(serial===epoch)onFinish?.(event,item);
        } catch(error) {
          if(serial===epoch)itemsPromise=null;
          reportError(error);release(effect);event.resolve?.(false);
        } finally {if(loadingEvent===event)loadingEvent=null;}
      }
    }
    finally {running=false;reportBusy();if(queue.length&&!disposed&&!clock.paused)void drain();}
  }
  const unsubscribe=clock.subscribe(()=>{
    if(active?.player)active.player.speed=clock.speed;
    if(!disposed&&!clock.paused)void drain();
  });
  return {
    get busy(){return isBusy();},
    get paused(){return clock.paused;},
    get speed(){return clock.speed;},
    setPaused(value){return clock.setPaused(value);},
    setSpeed(value){return clock.setSpeed(value);},
    cancel(){clear();},
    play(card,eventId,{player=card?.player,viewerSide=0}={}) {
      if(disposed||!enabled||!card?.code||!(Number(card.position)&5))return Promise.resolve(false);
      return new Promise(resolve=>{queue.push({id:eventId,card:{...card},player,viewerSide,resolve});reportBusy();void drain();});
    },
    update(state,{seek=false,presentation=state?.presentation}={}) {
      if(disposed||!state)return;
      enabled=state.animations_enabled!==false&&presentation?.cutin!==false&&presentation?.summon!==false&&['playing','finished'].includes(state.status);
      if(ownsClock){const speed=Number(state.playback_speed)||1;clock.setSpeed(Math.min(16,Math.max(0.01,speed)));}
      const events=(state.events||[]).filter(event=>Number.isFinite(Number(event.id))).sort((a,b)=>Number(a.id)-Number(b.id));
      if(duelId!==state.id||seek) {clear();duelId=state.id;cursor=events.at(-1)?.id||0;if(scheduled&&enabled)void items().catch(()=>{});return;}
      const fresh=events.filter(event=>Number(event.id)>cursor);cursor=Math.max(cursor,...fresh.map(event=>Number(event.id)),0);
      if(!enabled){clear();return;}
      if(scheduled){void items().catch(()=>{});return;}
      for(const event of fresh) {
        if(event.type!=="summon"||!event.at)continue;
        if(event.position!==undefined&&!(Number(event.position)&5))continue;
        const zone=event.at.location===4?"monster":event.at.location===8?"spell":null;
        // A server may publish several resolved steps together. The original
        // face-up summon card can have left/reused this slot by the final query.
        const card=event.card||zone&&state.players[event.at.player]?.zones?.[zone]?.find(card=>card.sequence===event.at.sequence);
        if(card?.code&&(card.position&5))queue.push({...event,card:{...card}});
      }
      // Keep every public summon descriptor; only the active preview allocates
      // Spine/DOM resources. Large native batches must not lose early cutins.
      reportBusy();
      void drain();
    },
    dispose(){if(disposed)return;disposed=true;unsubscribe();clear();if(ownsClock)clock.dispose();},
  };
}
