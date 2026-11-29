import test from 'node:test';
import assert from 'node:assert/strict';
import {createClientFrameLoop} from '../../../clients/web/client-frame-loop.js';

function harness(options = {}) {
  const pending = new Map(), listeners = new Map(), draws = [];
  let id = 0;
  const document = {hidden:false,addEventListener:(event,callback)=>listeners.set(event,callback),removeEventListener:event=>listeners.delete(event)};
  const loop = createClientFrameLoop(frame=>draws.push(frame), {document,
    requestAnimationFrame:callback=>{pending.set(++id,callback);return id;},cancelAnimationFrame:id=>pending.delete(id),...options});
  return {loop,draws,pending,listeners,document,
    tick(time) {const callbacks = [...pending.values()];pending.clear();for (const callback of callbacks) callback(time);},
    hide(value) {document.hidden=value;listeners.get('visibilitychange')?.();},
  };
}

test('30 FPS menus and 60 FPS duels cap actual callbacks on a 120 Hz display',()=>{
  for (const [options,expected] of [[{},30],[{frameLimit:60},60],[{frameLimit:45},45]]) {
    const h=harness(options);
    for (let frame=0;frame<=120;frame++) h.tick(frame*1000/120);
    assert.equal(h.draws.length-1,expected);
    assert.equal(h.draws[0].delta,0);assert.equal(h.draws[0].reset,true);
    assert.ok(Math.abs(h.draws.slice(1).reduce((sum,frame)=>sum+frame.delta,0)-1)<1e-10);
    assert.equal(h.pending.size,1);h.loop.dispose();assert.equal(h.pending.size,0);
  }
});

test('irregular refresh keeps fractional timing instead of rounding 45 FPS down to 30',()=>{
  const h=harness({frameLimit:45});let time=0;
  h.tick(time);
  for(let i=0;time<2000;i++){time+=[15,18,16,17][i%4];h.tick(time);}
  const rate=(h.draws.length-1)*1000/time;
  assert.ok(rate>43&&rate<46,`measured ${rate} FPS`);
  h.loop.dispose();
});

test('inactive routes and hidden pages cancel work and resume without animation catch-up',()=>{
  let enabled=true;const h=harness({enabled:()=>enabled});h.tick(0);h.tick(34);
  enabled=false;h.loop.refresh();assert.equal(h.pending.size,0);h.tick(500);assert.equal(h.draws.length,2);
  enabled=true;h.loop.refresh();h.tick(1000);assert.deepEqual(h.draws.at(-1),{time:1000,delta:0,reset:true});
  h.hide(true);assert.equal(h.pending.size,0);h.tick(4000);assert.equal(h.draws.length,3);
  h.hide(false);h.tick(5000);assert.deepEqual(h.draws.at(-1),{time:5000,delta:0,reset:true});
  h.loop.stop();assert.equal(h.pending.size,0);h.loop.start();h.tick(6000);assert.equal(h.draws.at(-1).delta,0);
  h.loop.dispose();h.loop.dispose();assert.equal(h.listeners.size,0);h.loop.start();assert.equal(h.pending.size,0);
});

test('live cap changes reset timing, preserve unlimited zero, and recover from invalid limits',()=>{
  let frameLimit=30;const h=harness({frameLimit:()=>frameLimit});h.tick(0);h.tick(10);assert.equal(h.draws.length,1);
  frameLimit=60;h.tick(20);assert.equal(h.draws.at(-1).reset,true);h.tick(30);assert.equal(h.draws.length,2);h.tick(40);assert.equal(h.draws.length,3);
  frameLimit=0;for(let time=50;time<=90;time+=10)h.tick(time);assert.equal(h.draws.length,8);
  frameLimit=NaN;h.tick(100);h.tick(110);h.tick(134);assert.equal(h.draws.length,10);
  h.loop.dispose();
});

test('preview loops do not schedule before ready or after disposal',()=>{
  const h=harness({autoStart:false});assert.equal(h.pending.size,0);h.loop.start();assert.equal(h.pending.size,1);
  const stale=[...h.pending.values()][0];h.loop.dispose();stale(100);assert.equal(h.draws.length,0);assert.equal(h.pending.size,0);
});
