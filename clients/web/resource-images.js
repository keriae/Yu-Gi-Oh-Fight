/** Show cached card thumbnails while one visible reader loads its full face. */
const marker='#ygo-card-full=';

export function progressiveCardResourceResolver(options={},extra={}) {
  if(typeof options.resourceURL==='function')options={preloader:options,...extra};
  const {preloader,document=globalThis.document,origin=globalThis.location?.origin || 'https://resources.invalid',
    MutationObserver=globalThis.MutationObserver,setTimeout:schedule=globalThis.setTimeout,
    clearTimeout:unschedule=globalThis.clearTimeout,debounceMs=200,now=()=>Date.now(),onError}=options;
  if(!preloader?.resourceURL)throw new TypeError('A resource preloader is required');
  const pending=new Map();let timer=null,active=null,observer=null,disposed=false;

  function card(value) {
    if(typeof value!=='string' || /[\\\u0000-\u001f]/.test(value))return null;
    let url;try{url=new URL(value,origin);}catch{return null;}
    const match=/^\/card-image\/(\d{1,10})$/.exec(url.pathname);
    if(url.origin!==origin || !match || Number(match[1])<=0)return null;
    const width=url.searchParams.get('width');
    if(width!==null && width!=='704')return null;
    url.searchParams.set('width','704');url.searchParams.sort();
    return {url,code:Number(match[1])};
  }
  function original(value) {
    if(typeof value==='string' && value.startsWith('blob:')) {
      const offset=value.indexOf(marker);
      if(offset>=0) {
        try {
          const wanted=decodeURIComponent(value.slice(offset+marker.length));
          if(card(wanted))return wanted;
        } catch { /* An unrelated fragment remains the preloader's source. */ }
      }
    }
    return preloader.originalURL?.(value) || value;
  }
  const sourceOf=image=>image.getAttribute?.('src') ?? image.src;
  const connected=image=>image.isConnected!==false;
  const stillWanted=(image,placeholder)=>connected(image) && sourceOf(image)===placeholder;
  const targets=placeholder=>[...(document?.querySelectorAll?.('img') || [])].filter(image=>stillWanted(image,placeholder));
  function requestPump(reset=false) {
    if(disposed || active || !pending.size)return;
    if(timer!==null) {
      if(!reset)return;unschedule(timer);
    }
    timer=schedule(()=>{timer=null;pump();},Math.max(0,debounceMs));
  }
  function watch() {
    if(observer || !MutationObserver || !document)return;
    observer=new MutationObserver(()=>{
      if(active && !active.targets.some(image=>stillWanted(image,active.job.placeholder)))active.controller.abort();
      requestPump();
    });
    observer.observe(document.documentElement || document,{subtree:true,childList:true,attributes:true,attributeFilter:['src']});
  }
  function enqueue(job) {
    const previous=pending.get(job.fullURL);
    if(previous?.placeholder===job.placeholder)return;
    pending.set(job.fullURL,{...job,queuedAt:now()});watch();requestPump(true);
  }
  function cachedFull(job,result) {
    let cached=preloader.resourceURL(job.fullURL);
    if(typeof cached==='string' && cached.startsWith('blob:'))return cached;
    if(result?.revision && job.url.searchParams.has('rv')) {
      const next=new URL(job.url);next.searchParams.set('rv',result.revision);next.searchParams.sort();
      cached=preloader.resourceURL(next.pathname+next.search+next.hash);
      if(typeof cached==='string' && cached.startsWith('blob:'))return cached;
    }
    return null;
  }
  async function download(job,images) {
    const controller=new AbortController(),request={job,targets:images,controller};active=request;
    try {
      let cached=cachedFull(job);
      if(!cached) {
        let result;
        if(typeof preloader.ensureCards==='function')result=await preloader.ensureCards([job.code],{
          locale:job.url.searchParams.get('locale') || undefined,style:job.url.searchParams.get('style') || undefined,
          width:704,signal:controller.signal});
        cached=cachedFull(job,result);
        if(!cached && typeof preloader.fetchCachedResource==='function') {
          await preloader.fetchCachedResource(job.fullURL,{signal:controller.signal});cached=cachedFull(job);
        }
      }
      if(!cached || disposed || controller.signal.aborted)return;
      // Only the captured nodes are eligible. A newer modal or a different
      // language/card may reuse this screen position while the request runs.
      for(const image of images)if(stillWanted(image,job.placeholder)) {
        if(image.setAttribute)image.setAttribute('src',cached);else image.src=cached;
      }
    } catch(error) {
      if(!disposed && !controller.signal.aborted)try{onError?.(error,{url:job.fullURL,code:job.code});}catch{}
    } finally {
      if(active===request)active=null;
      if(!disposed)pump();
    }
  }
  function pump() {
    if(disposed || active)return;
    let remaining=Infinity;
    for(const [key,job] of pending) {
      const images=targets(job.placeholder);
      if(!images.length){pending.delete(key);continue;}
      const wait=Math.max(0,debounceMs-(now()-job.queuedAt));
      if(wait){remaining=Math.min(remaining,wait);continue;}
      pending.delete(key);
      void download(job,images);return;
    }
    if(remaining!==Infinity && timer===null)timer=schedule(()=>{timer=null;pump();},remaining);
  }
  function resolve(value) {
    if(disposed)return preloader.resourceURL(original(value));
    const source=original(value),full=preloader.resourceURL(source);
    if(typeof full==='string' && full.startsWith('blob:'))return full;
    const wanted=card(source);if(!wanted)return full;
    const thumbnail=new URL(wanted.url);thumbnail.searchParams.set('width','352');thumbnail.searchParams.delete('v');thumbnail.hash='';thumbnail.searchParams.sort();
    const small=preloader.resourceURL(thumbnail.pathname+thumbnail.search);
    if(typeof small!=='string' || !small.startsWith('blob:'))return full;
    // Older callers may omit language/style; the cached thumbnail identifies
    // the effective preferences without guessing a different card variant.
    try {
      const effective=new URL(preloader.originalURL?.(small) || thumbnail,origin);
      for(const key of ['locale','style'])if(!wanted.url.searchParams.has(key) && effective.searchParams.has(key))wanted.url.searchParams.set(key,effective.searchParams.get(key));
      if(!wanted.url.searchParams.has('v') && !wanted.url.searchParams.has('rv') && effective.searchParams.has('rv'))wanted.url.searchParams.set('rv',effective.searchParams.get('rv'));
    } catch{}
    wanted.url.searchParams.sort();const fullURL=wanted.url.pathname+wanted.url.search+wanted.url.hash;
    const placeholder=small.split('#')[0]+marker+encodeURIComponent(fullURL);
    enqueue({...wanted,fullURL,placeholder});return placeholder;
  }
  return {resolve,original,
    dispose(){disposed=true;if(timer!==null)unschedule(timer);timer=null;observer?.disconnect();pending.clear();active?.controller.abort();}};
}

export const createProgressiveCardResourceResolver=progressiveCardResourceResolver;
