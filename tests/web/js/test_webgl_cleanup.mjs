/** Exercise the shipping WebGL runner's process boundary with owned Node
 * children. No browser or user process participates in these regressions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

const source=fs.readFileSync(new URL('./test_duel_scene_webgl.mjs',import.meta.url),'utf8'),
  start=source.indexOf('async function reclaimChromium('),end=source.indexOf('\nconst client=',start);
assert.ok(start>=0&&end>start);

function cleanupFor(child,signals) {
  return vm.runInNewContext(source.slice(start,end)+'\nreclaimChromium',{
    delay:milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds)),Promise,JSON,Error,spawn,
    process:{platform:process.platform,kill(pid,signal){
      assert.equal(pid,-child.pid,'termination can only target the owned detached group');
      signals.push(signal);return process.kill(pid,signal);
    }},
  });
}

test('WebGL cleanup lets an initiated graceful close finish without interrupting the owned browser',
  {skip:process.platform==='win32',timeout:5000},async()=>{
    const child=spawn(process.execPath,['-e',"process.send('ready'); process.on('message',()=>setTimeout(()=>process.exit(0),80));"],
      {detached:true,stdio:['ignore','pipe','pipe','ipc']}),signals=[],closed=once(child,'close');
    let didClose=false,exited=false;
    closed.then(()=>didClose=true);child.once('exit',()=>exited=true);child.stdout.resume();child.stderr.resume();
    try {
      await once(child,'message');child.send('close');
      await cleanupFor(child,signals)(child,closed,()=>didClose,()=>exited,()=>{},[]);
      assert.equal(didClose,true);assert.equal(child.exitCode,0);assert.equal(child.signalCode,null);
      assert.deepEqual(signals,[],'normal child teardown must not receive SIGTERM');
      assert.equal(child.stdout.readableEnded,true);assert.equal(child.stderr.readableEnded,true);
    } finally {
      if(!exited){process.kill(-child.pid,'SIGKILL');}
      await closed;
    }
  });

test('WebGL cleanup waits for late inherited pipes without signalling an exited parent',
  {skip:process.platform==='win32',timeout:6000},async()=>{
    const child=spawn(process.execPath,['-e',
      "require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},2000)'],{stdio:['ignore','inherit','inherit']}); process.exit(0);"],
      {detached:true,stdio:['ignore','pipe','pipe']}),signals=[],closed=once(child,'close');
    let didClose=false,exited=false;
    closed.then(()=>didClose=true);child.once('exit',()=>exited=true);child.stdout.resume();child.stderr.resume();
    try {
      await once(child,'exit');
      assert.equal(didClose,false,'the exited parent still has actual inherited output pipes');
      await cleanupFor(child,signals)(child,closed,()=>didClose,()=>exited,()=>{},[]);
      assert.equal(didClose,true);assert.equal(child.stdout.readableEnded,true);assert.equal(child.stderr.readableEnded,true);
      assert.deepEqual(signals,[],'an exited parent cannot prove ownership for another group signal');
    } finally {
      if(!exited){process.kill(-child.pid,'SIGKILL');}
      await closed;
    }
  });

test('WebGL cleanup reaps a live owned group before a fast leader exit can strand its reporter pipe',
  {skip:process.platform==='win32',timeout:6000},async()=>{
    const child=spawn(process.execPath,['-e',
      "require('node:child_process').spawn(process.execPath,['-e',\"process.on('SIGTERM',()=>{}); setTimeout(()=>{},4000);\"],{stdio:['ignore','inherit','inherit']}); process.on('SIGTERM',()=>process.exit(0)); process.send('ready'); setInterval(()=>{},1000);"],
      {detached:true,stdio:['ignore','pipe','pipe','ipc']}),signals=[],closed=once(child,'close');
    let didClose=false,exited=false;
    closed.then(()=>didClose=true);child.once('exit',()=>exited=true);child.stdout.resume();child.stderr.resume();
    try {
      await once(child,'message');
      await cleanupFor(child,signals)(child,closed,()=>didClose,()=>exited,()=>{},[]);
      assert.deepEqual(signals,['SIGKILL'],'one signal acts while the leader still proves ownership');
      assert.equal(child.signalCode,'SIGKILL');assert.equal(didClose,true);
      assert.equal(child.stdout.readableEnded,true);assert.equal(child.stderr.readableEnded,true);
    } finally {
      if(!exited){process.kill(-child.pid,'SIGKILL');}
      await closed;
    }
  });
