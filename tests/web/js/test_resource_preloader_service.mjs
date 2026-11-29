import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createResourcePreloader} from '../../../clients/web/resource-preloader.js';

const root=fileURLToPath(new URL('../../../',import.meta.url));

test('real server card packs persist once and unchanged cards survive a JavaScript release update',{timeout:30000},async()=>{
  const script=`
import json,sys
from pathlib import Path
from tests.web.python.test_server import ServerTests
from services.game import server
fixture=ServerTests();fixture.setUp()
try:
    static=Path(fixture.temp.name)/'public-static';static.mkdir()
    (static/'app.js').write_text('export const release = 1;')
    server.STATIC=static
    print('PRELOADER_READY '+json.dumps({'base':fixture.base,'static':str(static)}),flush=True)
    sys.stdin.readline()
finally:
    fixture.tearDown()
`;
  const python=path.join(root,'.tools/web-python/bin/python'),child=spawn(fs.existsSync(python)?python:'python3',['-u','-c',script],{cwd:root,stdio:['pipe','pipe','pipe']});
  let output='',errors='',closed=false;const exited=new Promise(resolve=>child.once('close',()=>{closed=true;resolve();}));
  child.stderr.setEncoding('utf8');child.stderr.on('data',value=>{errors+=value;});
  try {
    const ready=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Resource fixture did not start: '+errors)),15000);
    child.stdout.setEncoding('utf8');child.stdout.on('data',value=>{output+=value;const match=output.match(/PRELOADER_READY (.+)\n/);if(match){clearTimeout(timer);resolve(JSON.parse(match[1]));}});
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('close',()=>{clearTimeout(timer);reject(new Error('Resource fixture exited: '+errors));});
    });
    const values=new Map(),store={all:async()=>[...values.values()],get:async key=>values.get(key),put:async record=>values.set(record.url,record)},requests=[];
    let objectId=0;
    const loader=createResourcePreloader({origin:ready.base,store,decode:async()=>{},createObjectURL:()=>`blob:test/${++objectId}`,revokeObjectURL:()=>{},
      fetch:async(url,options)=>{requests.push(url);return fetch(ready.base+url,options);}});
    const firstProgress=[],first=await loader.ensureCards([1,2,1],{locale:'zh-CN',width:352,onProgress:value=>firstProgress.push(value)});
    assert.equal(first.completed,2);assert.equal(first.cacheHits,0);assert.ok(firstProgress.at(-1).downloadedBytes>0);
    const firstPackCount=requests.filter(url=>url.startsWith('/api/resources/pack?')).length;assert.equal(firstPackCount,1);
    assert.equal(values.size,2);for(const record of values.values()){assert.match(record.cache_id,/^[a-f0-9]{64}$/);assert.ok(record.blob.size>0);}
    fs.writeFileSync(path.join(ready.static,'app.js'),'export const release = 2;');
    const nextProgress=[],next=await loader.ensureCards([1,2],{locale:'zh-CN',width:352,onProgress:value=>nextProgress.push(value)});
    assert.notEqual(next.revision,first.revision);assert.equal(next.cacheHits,2);assert.equal(nextProgress.at(-1).downloadedBytes,0);
    assert.equal(requests.filter(url=>url.startsWith('/api/resources/pack?')).length,firstPackCount);
    assert.equal([...values.values()].filter(record=>record.blob instanceof Blob).length,2);
    loader.dispose();
    const restored=createResourcePreloader({origin:ready.base,store,decode:async()=>{},createObjectURL:()=>`blob:test/${++objectId}`,revokeObjectURL:()=>{},
      fetch:async(url,options)=>{requests.push(url);return fetch(ready.base+url,options);}});
    assert.equal((await restored.ensureCards([1,2],{locale:'zh-CN',width:352})).cacheHits,2);
    assert.equal(requests.filter(url=>url.startsWith('/api/resources/pack?')).length,1);
    restored.dispose();
  } finally {
    if(!child.stdin.destroyed)child.stdin.end('\n');await Promise.race([exited,new Promise(resolve=>{setTimeout(resolve,5000).unref();})]);
    if(!closed)child.kill('SIGTERM');
  }
});
