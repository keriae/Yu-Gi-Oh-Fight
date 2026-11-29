export const DEFAULT_DUEL_PRESENTATION_SPEED=1.5;

/** Accumulate presentation time so changing acceleration never reweights the
 * elapsed part of an animation. Native Stop only blocks the next package:
 * paused is a queue gate, and an animation already running keeps its clock.
 */
export function createDuelPresentationClock({
  now=()=>globalThis.performance?.now?.()??Date.now(),
  setTimeout:schedule=globalThis.setTimeout,clearTimeout:cancel=globalThis.clearTimeout,
  onError=()=>{},
}={}) {
  if(typeof now!=='function'||typeof schedule!=='function'||typeof cancel!=='function')throw new TypeError('演出时钟需要时间和定时器。');
  let wall=Number(now()),time=wall,speed=1,paused=false,disposed=false,nextId=0;
  if(!Number.isFinite(wall))throw new TypeError('演出时钟时间不合法。');
  const timers=new Map(),listeners=new Set();
  function sample() {
    const current=Number(now());
    if(Number.isFinite(current)&&current>wall){time+=(current-wall)*speed;wall=current;}
    return time;
  }
  function arm(timer) {
    if(timer.handle!==null)cancel(timer.handle);
    timer.handle=schedule(()=>{
      timer.handle=null;
      if(disposed||!timers.has(timer.id))return;
      if(sample()+0.01<timer.deadline){arm(timer);return;}
      timers.delete(timer.id);timer.callback();
    },Math.max(0,(timer.deadline-sample())/speed));
  }
  function notify() {
    for(const listener of [...listeners]) {
      try {listener({paused,speed});}
      catch(error) {try {onError(error);} catch {}}
    }
  }
  return {
    now:sample,
    get paused(){return paused;},
    get speed(){return speed;},
    setPaused(value) {
      if(typeof value!=='boolean')throw new TypeError('演出暂停状态需为布尔值。');
      if(disposed||paused===value)return false;
      sample();paused=value;notify();return true;
    },
    setSpeed(value) {
      if(!Number.isFinite(value)||value<=0||value>16)throw new TypeError('演出速度需为大于 0 且不超过 16 的数值。');
      if(disposed||speed===value)return false;
      sample();speed=value;
      for(const timer of timers.values())arm(timer);
      notify();return true;
    },
    subscribe(listener) {
      if(typeof listener!=='function')throw new TypeError('演出状态监听器不合法。');
      if(disposed)return ()=>{};
      listeners.add(listener);return ()=>listeners.delete(listener);
    },
    setTimeout(callback,delay=0) {
      if(typeof callback!=='function'||!Number.isFinite(delay)||delay<0)throw new TypeError('演出定时器不合法。');
      if(disposed)return null;
      const timer={id:++nextId,callback,deadline:sample()+delay,handle:null};
      timers.set(timer.id,timer);arm(timer);return timer.id;
    },
    clearTimeout(id) {
      const timer=timers.get(id);if(!timer)return;
      if(timer.handle!==null)cancel(timer.handle);timers.delete(id);
    },
    dispose() {
      if(disposed)return;disposed=true;
      for(const timer of timers.values())if(timer.handle!==null)cancel(timer.handle);
      timers.clear();listeners.clear();
    },
  };
}

/** Keep server AI responses behind the browser's actual presentation queue.
 * A 30-second server lease expires if this tab disconnects. API calls include
 * the same authenticated session/CSRF handling as the rest of the client.
 */
export function mountDuelPresentationSync({
  duelId,api,isBusy,onError=()=>{},onReady=()=>{},onAcknowledged=()=>{},onClock=()=>{},clientId,presentationClock,
  heartbeatMs=10000,sampleMs=50,now=()=>globalThis.performance?.now?.()??Date.now(),
  requestTimeoutMs=10000,
  setTimeout:schedule=globalThis.setTimeout,clearTimeout:cancel=globalThis.clearTimeout,
}={}) {
  if(!duelId||typeof api!=='function'||typeof isBusy!=='function')throw new TypeError('决斗演出同步需要房间、API 和演出状态。');
  if(!Number.isFinite(requestTimeoutMs)||requestTimeoutMs<=0||requestTimeoutMs>=30000)throw new TypeError('演出同步请求超时需小于 30 秒租约。');
  clientId=clientId||globalThis.crypto?.randomUUID?.()||`presentation-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  if(!/^[a-zA-Z0-9_-]{1,80}$/.test(clientId))throw new TypeError('演出同步客户端标识不合法。');
  const path=`/api/duels/${encodeURIComponent(duelId)}/presentation`;
  let disposed=false,timer=null,latestRevision=-1,completedRevision=-1,acknowledgedRevision=-1,
    inFlight=null,dirty=true,lastAttempt=-Infinity,retryAt=0,failures=0,release=null,registered=false,
    localPaused=false,playbackEnabled=!!presentationClock,busyFailed=false;
  const isPaused=()=>presentationClock?!!presentationClock.paused:localPaused;
  function report(error) {try {onError(error);} catch {}}
  function notify(callback,...args) {try {callback(...args);} catch(error) {report(error);}}
  function send(method,body) {
    const controller=new AbortController();
    let deadline=null,timedOut=false;
    const source=Promise.resolve().then(()=>api(path,method,body,{signal:controller.signal,timeoutMs:requestTimeoutMs}));
    const promise=new Promise((resolve,reject)=>{
      deadline=schedule(()=>{
        deadline=null;timedOut=true;
        const error=new Error('演出同步请求超时');error.name='TimeoutError';
        controller.abort(error);reject(error);
      },requestTimeoutMs);
      source.then(resolve,reject);
    }).finally(()=>{if(deadline!==null){cancel(deadline);deadline=null;}});
    const request={promise,source,abort:()=>controller.abort(),get timedOut(){return timedOut;}};
    if(method==='POST')source.then(()=>{
      // Include older attempts that timed out before a newer heartbeat. Their
      // eventual completion must not revive a lease after this tab departed.
      if(disposed&&request.timedOut)void remove();
    },()=>{});
    return request;
  }
  function remove() {return send('DELETE',{client_id:clientId}).promise.catch(()=>{});}
  async function flush() {
    if(disposed||inFlight||!dirty||now()<retryAt)return false;
    dirty=false;lastAttempt=now();
    const revision=completedRevision,paused=isPaused(),body={client_id:clientId,completed_revision:revision};
    if(playbackEnabled)body.paused=paused;
    let succeeded=false;
    const request=send('POST',body);
    inFlight=request;
    try {
      const response=await request.promise,accepted=response?.completed_revision;
      if(disposed)return false;
      if(!Number.isSafeInteger(accepted)||accepted<-1)throw new Error('演出同步响应缺少有效的完成版本。');
      acknowledgedRevision=Math.max(acknowledgedRevision,Math.min(revision,accepted));failures=0;retryAt=0;
      // Completing the responder's presentation starts its decision clock
      // without another engine revision. Display that snapshot immediately.
      if(response && Object.hasOwn(response,'clock'))notify(onClock,response.clock);
      if(acknowledgedRevision<revision){dirty=true;retryAt=now()+1000;}
      succeeded=true;
      return true;
    } catch(error) {
      dirty=true;failures++;retryAt=now()+Math.min(10000,1000*2**Math.min(4,failures-1));
      if(!disposed&&failures===1)report(error);
      return false;
    } finally {
      if(inFlight===request)inFlight=null;
      if(!disposed&&succeeded) {
        if(!registered){registered=true;notify(onReady);}
        if(!isPaused()&&latestRevision>=0&&acknowledgedRevision>=latestRevision)notify(onAcknowledged,acknowledgedRevision);
      }
      if(!disposed&&(completedRevision>revision||paused!==isPaused())){dirty=true;void flush();}
    }
  }
  function check() {
    if(disposed)return;
    try {
      // update() must run after the scene and cutins have enqueued this exact
      // snapshot. No revision is completed merely because a poll received it.
      if(!isPaused()&&latestRevision>=0&&!isBusy()&&latestRevision>completedRevision){completedRevision=latestRevision;dirty=true;}
      busyFailed=false;
    } catch(error) {if(!busyFailed){busyFailed=true;report(error);}}
    if(now()-lastAttempt>=heartbeatMs)dirty=true;
    void flush();
  }
  function tick() {
    timer=null;if(disposed)return;check();timer=schedule(tick,sampleMs);
  }
  function playbackChanged() {if(disposed)return;playbackEnabled=true;dirty=true;retryAt=0;check();}
  const unsubscribe=presentationClock?.subscribe?.(playbackChanged);
  const ready=flush();timer=schedule(tick,sampleMs);
  return {
    ready,
    clientId,
    update(state) {
      if(disposed||state?.id!==duelId)return;
      const revision=Number(state.revision);
      if(!Number.isSafeInteger(revision)||revision<0)return;
      latestRevision=Math.max(latestRevision,revision);check();
    },
    check,
    setPaused(value) {
      if(disposed)return false;
      if(typeof value!=='boolean')throw new TypeError('演出暂停状态需为布尔值。');
      if(presentationClock)return presentationClock.setPaused(value);
      if(localPaused===value)return false;
      localPaused=value;playbackChanged();return true;
    },
    dispose() {
      if(release)return release;
      disposed=true;unsubscribe?.();if(timer!==null){cancel(timer);timer=null;}
      // A registration that completes after DELETE would recreate the lease.
      // Wait only for its bounded attempt; abort transport immediately. If an
      // API ignores cancellation and settles late, release that lease again.
      const pending=inFlight;
      pending?.abort();
      release=Promise.resolve(pending?.promise).catch(()=>{}).then(remove);
      return release;
    },
    get completedRevision(){return completedRevision;},
    get acknowledgedRevision(){return acknowledgedRevision;},
    get paused(){return isPaused();},
    get pending(){return isPaused()||!!inFlight||acknowledgedRevision<latestRevision;},
  };
}
