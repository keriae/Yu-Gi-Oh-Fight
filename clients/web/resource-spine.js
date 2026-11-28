/** Preserve native atlas paths while its private XHR/Image loaders read blobs. */
import {publicResourceURL} from './resource-cache.js';

export function createCachedSpineDownloader(runtime,{resolve=publicResourceURL,fetch:fetchResource=globalThis.fetch?.bind(globalThis)}={}) {
  if(typeof runtime?.Downloader!=='function')return undefined;
  const downloader=new runtime.Downloader(),raw=downloader.rawDataUris || {};
  const stored=path=>{
    if(typeof path!=='string')return null;
    const url=resolve(path);return typeof url==='string' && url.startsWith('blob:')?url:null;
  };
  downloader.rawDataUris=new Proxy(raw,{get(target,key){return stored(key) || Reflect.get(target,key);}});
  for(const [method,binary] of [['downloadText',false],['downloadBinary',true]]) {
    const original=downloader[method]?.bind(downloader);
    if(!original)continue;
    downloader[method]=(path,success,error)=>{
      const url=stored(path);
      if(!url || !fetchResource)return original(path,success,error);
      Promise.resolve().then(()=>fetchResource(url)).then(async response=>{
        if(!response.ok)throw new Error('召唤演出缓存无法读取');
        return binary?new Uint8Array(await response.arrayBuffer()):response.text();
      }).then(success).catch(reason=>error?.(0,reason.message || String(reason)));
    };
  }
  return downloader;
}
