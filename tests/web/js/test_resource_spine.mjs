import test from 'node:test';
import assert from 'node:assert/strict';
import {createCachedSpineDownloader} from '../../../clients/web/resource-spine.js';

class Downloader {
  rawDataUris={};fallback=[];
  downloadText(path,success){this.fallback.push(path);success('uncached');}
  downloadJson(path,success,error){this.downloadText(path,text=>success(JSON.parse(text)),error);}
  downloadBinary(path,success){this.fallback.push(path);success(new Uint8Array([9]));}
}

test('cached Spine JSON, atlas and texture paths use local blobs even on dotless localhost',async()=>{
  const urls={'/assets/cutin/a.json':'blob:http://localhost/json','/assets/cutin/a.atlas':'blob:http://localhost/atlas',
    '/assets/cutin/page.png':'blob:http://localhost/png','/assets/cutin/a.skel':'blob:http://localhost/binary'},requests=[];
  const downloader=createCachedSpineDownloader({Downloader},{resolve:path=>urls[path] || path,fetch:async url=>{
    requests.push(url);return url.endsWith('json')?Response.json({name:'青眼白龙'}):new Response(url.endsWith('binary')?new Uint8Array([1,2,3]):'page.png\n');
  }});
  const json=await new Promise((resolve,reject)=>downloader.downloadJson('/assets/cutin/a.json',resolve,reject));
  assert.equal(json.name,'青眼白龙');
  assert.equal(await new Promise((resolve,reject)=>downloader.downloadText('/assets/cutin/a.atlas',resolve,reject)),'page.png\n');
  assert.deepEqual(await new Promise((resolve,reject)=>downloader.downloadBinary('/assets/cutin/a.skel',resolve,reject)),new Uint8Array([1,2,3]));
  assert.equal(downloader.rawDataUris['/assets/cutin/page.png'],urls['/assets/cutin/page.png']);
  assert.equal(downloader.fallback.length,0);assert.equal(requests.length,3);
});

test('uncached paths preserve the native downloader and invalid cached JSON uses its error callback',async()=>{
  const downloader=createCachedSpineDownloader({Downloader},{resolve:path=>path.includes('broken')?'blob:http://localhost/broken':path,
    fetch:async()=>new Response('not json')});
  assert.equal(await new Promise(resolve=>downloader.downloadText('/assets/missing.atlas',resolve)),'uncached');
  downloader.rawDataUris['/assets/custom.png']='data:image/png;base64,example';
  assert.equal(downloader.rawDataUris['/assets/custom.png'],'data:image/png;base64,example');
  const error=await new Promise(resolve=>downloader.downloadJson('/assets/broken.json',()=>assert.fail('invalid JSON passed'),(status,message)=>resolve({status,message})));
  assert.equal(error.status,0);assert.ok(error.message);assert.deepEqual(downloader.fallback,['/assets/missing.atlas']);
  assert.equal(createCachedSpineDownloader({}),undefined);
});
