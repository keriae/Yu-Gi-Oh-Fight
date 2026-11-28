/** Race, playback and hidden-information regressions for the shipping module.
 * DOM painting is stubbed. Three.js and timers are supplied by the host so
 * these tests exercise the component without requiring a WebGL context.
 * Run: node --test tests/web/js/test_replay_browser.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";
import {DEFAULT_DUEL_PRESENTATION_SPEED} from '../../../clients/web/duel-presentation-sync.js';
import {configureResourceCache} from '../../../clients/web/resource-cache.js';
const source = fs.readFileSync(
  new URL("../../../clients/web/replay-browser.js", import.meta.url),
  "utf8",
);
const { mountReplayBrowser } = await import(
  `data:text/javascript;base64,${Buffer.from(source.replace(/(from\s+['"])(\.\/[^'"]+)(['"])/g,(_,prefix,path,suffix)=>`${prefix}${new URL(path,new URL('../../../clients/web/',import.meta.url)).href}${suffix}`)).toString("base64")}`
);
const pending = () => {
  let resolve, reject;
  const promise = new Promise((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
};
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const item = (id, name = id) => ({
  id,
  players: [
    { id: "self", name },
    { id: "other", name: "对手" },
  ],
  recorded_at: 1700000000,
  updated_at: 1700000000,
  frame_count: 3,
});
const frame = (revision, code = 0) => ({
  id: "A",
  revision,
  turn: revision,
  phase: "主要阶段1",
  board: { viewer_side: 0 },
  events: [],
  prompt: { actions: [{ id: "must-not-be-interactive" }] },
  selected_cards: [{ player: 0, location: 4, sequence: 0 }],
  players: [
    {
      id: "self",
      name: "我",
      lp: 8000,
      zones: {
        hand: [{ code, location: 2, sequence: 0 }],
        deck: [{ code: 0, location: 1, sequence: 0 }],
      },
    },
    {
      id: "other",
      name: "对手",
      lp: 8000,
      zones: { hand: [{ code: 0, location: 2, sequence: 0 }] },
    },
  ],
  log: [`第 ${revision} 步`],
});
const record = (id = "A", name = "我", withFrames = true) => ({
  id,
  status: "finished",
  winner: "self",
  turn: 3,
  players: [
    { id: "self", name, lp: 8000 },
    { id: "other", name: "对手", lp: 0 },
  ],
  log: ["决斗结束"],
  ...(withFrames
    ? {
        frames: [frame(1), frame(2, 89631139), frame(3)],
        frames_truncated: true,
      }
    : {}),
});

function dom({stageWidth=0,stageHeight=0,theme}={}) {
  const doc = { activeElement: null, documentElement:{dataset:{theme}} },
    all = new Map(),
    created = [];
  class Element {
    constructor(name, parent = null) {
      this.name = name;
      this.parent = parent;
      this.ownerDocument = doc;
      this.dataset = {};
      this.style = {setProperty(key,value){this[key]=value;}};
      this.listeners = new Map();
      this.attributes = new Map();
      this.children = [];
      this.hidden = false;
      this.disabled = false;
      this.value = "";
      this.scrollTop = 0;
      this.scrollHeight = 1000;
      this.clientHeight = 200;
      if(name==='.replay-browser-player'){this.clientWidth=stageWidth;this.clientHeight=stageHeight;}
      this.isConnected = true;
      this._html = "";
      this.classes = new Set();
      this.classList = {
        toggle: (name, value) =>
          value ? this.classes.add(name) : this.classes.delete(name),
      };
    }
    appendChild(child) {
      child.parent = this;
      this.children.push(child);
    }
    remove() {
      if (this.parent)
        this.parent.children = this.parent.children.filter(
          (child) => child !== this,
        );
      this.parent = null;
      this.isConnected = false;
      if (this.name === "root") for (const node of all.values()) { node.isConnected = false; for (const child of node.children) child.isConnected = false; }
    }
    setAttribute(key, value) {
      this.attributes.set(key, String(value));
    }
    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(listener);
    }
    removeEventListener(type, listener) {
      this.listeners.set(
        type,
        (this.listeners.get(type) || []).filter((value) => value !== listener),
      );
    }
    contains(element) {
      for (let current = element; current; current = current.parent)
        if (current === this) return true;
      return false;
    }
    closest(selector) {
      if(selector==='[data-native-action]'&&this.dataset.nativeAction)return this;
      if (selector === "[data-replay-id]" && this.dataset.replayId) return this;
      if (selector === "[data-replay-action]" && this.dataset.replayAction)
        return this;
      if (
        selector === "[data-replay-visible-card]" &&
        this.dataset.replayVisibleCard
      )
        return this;
      return this.parent?.closest(selector) || null;
    }
    querySelector(selector) {
      if (/^\[data-duel-/.test(this.name) && [".native-hud-tooltip", ".native-hud-glyph"].includes(selector)) {
        let child = this.children.find(child => child.name === selector);
        if (!child) { child = new Element(selector, this); this.appendChild(child); }
        return child;
      }
      if (!all.has(selector)) {
        const child = new Element(selector, root),
          action = selector.match(/data-replay-action="([^"]+)"/);
        if (action) child.dataset.replayAction = action[1];
        if (selector === "select") child.value = "1";
        if (selector === 'input[type="range"]') child.value = "0";
        if (
          selector === ".replay-browser-player" ||
          selector === ".replay-browser-card" ||
          selector === ".replay-browser-dialog-layer"
        )
          child.hidden = true;
        all.set(selector, child);
      }
      return all.get(selector);
    }
    querySelectorAll(selector) {
      if (selector === "[data-replay-id]")
        return this.children.filter((child) => child.dataset.replayId);
      const types = selector.split(",").map(part => part.match(/^(button|input|select):not\(:disabled\)$/)?.[1]);
      return this.children.filter(child => !child.disabled && types.includes(child.name));
    }
    set innerHTML(value) {
      this._html = value;
      if (this.name === ".replay-browser-list") {
        for (const child of this.children) { child.isConnected = false; child.parent = null; }
        this.children = [];
        for (const match of value.matchAll(/data-replay-id="([^"]+)"/g)) {
          const row = new Element("row", this);
          row.dataset.replayId = match[1];
          this.children.push(row);
        }
      }
    }
    get innerHTML() {
      return this._html;
    }
    focus() {
      doc.activeElement = this;
      root.emit("focusin", this);
    }
    click() {
      this.clicked = true;
      this.emit('click');
      root.emit("click", this);
    }
    scrollIntoView() {}
    setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;}
    emit(type, target = this, extra = {}) {
      for (const listener of this.listeners.get(type) || [])
        listener({ target, key: "", preventDefault() {}, ...extra });
    }
  }
  let root;
  doc.createElement = (tag) => {
    const element = new Element(tag === "section" ? "root" : tag);
    if (tag === "section") root = element;
    created.push(element);
    return element;
  };
  const host = new Element("host");
  return {
    doc,
    host,
    created,
    get root() {
      return root;
    },
    node: (selector) => root.querySelector(selector),
    get rows() {
      return all.get(".replay-browser-list")?.children || [];
    },
    action(name) {
      const button = root.querySelector(`[data-replay-action="${name}"]`);
      root.emit("click", button);
    },
  };
}
function clock() {
  const saved = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      performance:globalThis.performance,
    },
    timers = new Map();
  let id = 0,now=0;
  globalThis.performance={now:()=>now};
  globalThis.setTimeout = (callback, delay) => {
    timers.set(++id, { callback, delay });
    return id;
  };
  globalThis.clearTimeout = (id) => timers.delete(id);
  return {
    timers,
    advance(ms) {now+=ms;},
    tick() {
      const [id, timer] = timers.entries().next().value || [];
      if (timer) {
        timers.delete(id);
        now+=timer.delay;
        timer.callback();
      }
    },
    restore() {
      Object.assign(globalThis, saved);
    },
  };
}

test('real HTTP CPU and model replay identities keep their distinct mode and seat labels in both themes',{timeout:20000},async()=>{
  // The shipping HTTP handlers and room recorder produce these payloads in
  // temporary account storage. Rule decisions are irrelevant to the labels.
  const {stdout}=await promisify(execFile)(process.env.YGO_TEST_PYTHON||'python3',['-u','-c',`
import json
from unittest.mock import patch
from tests.web.python.test_cpu_rooms import CpuRoomTests
case = CpuRoomTests()
case.setUp()
try:
    case.cpu_catalog()
    records = {}
    for mode, body in (
        ('cpu', {'mode': 'cpu', 'deck_id': 'starter', 'cpu_opponent_id': 'level-eight'}),
        ('ai', {'mode': 'ai', 'deck_id': 'starter', 'ai_local': True}),
    ):
        with patch.object(case.app, 'run_ai'):
            status, created, _ = case.a.request('/api/duels', 'POST', body)
            assert status == 201, created
            room = created['duel_id']
            status, ended, _ = case.a.request('/api/duels/' + room + '/surrender', 'POST', {})
            assert status == 200, ended
            status, replay, _ = case.a.request('/api/replays/' + room)
            assert status == 200, replay
            status, listing, _ = case.a.request('/api/replays')
            assert status == 200, listing
            records[mode] = {'record': replay, 'item': next(item for item in listing['items'] if item['id'] == room)}
    print('REPLAY_CONTRACT ' + json.dumps(records, ensure_ascii=False))
finally:
    case.tearDown()
`],{cwd:fileURLToPath(new URL('../../..',import.meta.url)),timeout:15000,maxBuffer:1024*1024});
  const payload=JSON.parse(stdout.split('\n').find(line=>line.startsWith('REPLAY_CONTRACT ')).slice('REPLAY_CONTRACT '.length));
  assert.equal(payload.cpu.record.players[1].cpu,true);
  assert.equal(payload.cpu.record.players[1].ai,true);
  assert.equal(payload.cpu.item.mode,'cpu');
  assert.equal(payload.ai.record.players[1].ai,true);
  assert.notEqual(payload.ai.record.players[1].cpu,true);
  const legacy=structuredClone(payload.cpu);delete legacy.record.players[1].cpu;
  for(const theme of ['light','classic'])for(const [label,value] of [['cpu',payload.cpu],['legacy-cpu',legacy],['ai',payload.ai]]) {
    const ui=dom({theme}),mode=label==='ai'?'AI 对战':'人机对战',role=label==='ai'?'AI 分身':'电脑';
    const control=mountReplayBrowser(ui.host,{api:async path=>path==='/api/replays'?{items:[value.item]}:value.record});
    try {
      await control.ready;ui.rows[0].focus();await flush();
      const html=ui.node('.replay-browser-preview').innerHTML;
      assert.match(html,new RegExp(mode),`${theme}/${label}: mode`);
      const seats=[...html.matchAll(/<button[^>]+data-replay-deck="[^"]+"[\s\S]*?<small>([^<]*)<\/small>/g)].map(match=>match[1]);
      assert.equal(seats.length,2);
      assert.doesNotMatch(seats[0],/电脑|AI 分身/,`${theme}/${label}: human seat`);
      assert.match(seats[1],new RegExp(` · ${role} · `),`${theme}/${label}: automated seat`);
    } finally {control.dispose();}
  }
});

function videoFixture(t,ui) {
  const keys=['MediaRecorder','document','requestAnimationFrame','cancelAnimationFrame'],saved=new Map(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{for(const [key,descriptor] of saved)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];});
  const recordings=[],frames=new Map();let id=0;
  globalThis.document=ui.doc;
  globalThis.requestAnimationFrame=callback=>{frames.set(++id,callback);return id;};
  globalThis.cancelAnimationFrame=id=>frames.delete(id);
  globalThis.MediaRecorder=class {
    static isTypeSupported(type){return type==='video/webm';}
    constructor(stream){this.stream=stream;this.state='inactive';recordings.push(this);}
    start(){this.state='recording';}
    stop(){this.state='inactive';this.onstop?.();}
  };
  const createElement=ui.doc.createElement;
  ui.doc.createElement=tag=>tag==='canvas'?{
    getContext:()=>({drawImage(){},save(){},scale(){},restore(){},fillRect(){},strokeRect(){},fillText(){}}),
    captureStream:()=>{const track={stops:0,stop(){this.stops++;}};return {getTracks:()=>[track],addTrack(){}};},
  }:createElement(tag);
  const canvas={width:1920,height:1080,captureStream(){},setAttribute(){}};
  return {recordings,frames,loadScene:async()=>({mountDuelScene(){return {canvas,update(){},dispose(){}};}})};
}

test('video export reserves its action before audio resumes so repeated clicks create one recorder',async t=>{
  const time=clock(),ui=dom(),video=videoFixture(t,ui),audio=pending();let resumes=0;
  const control=mountReplayBrowser(ui.host,{record:record(),api:async()=>{throw new Error('No gameplay request allowed');},loadScene:video.loadScene,onAudioResume:()=>{resumes++;return audio.promise;}});
  try {
    await control.ready;
    assert.equal(ui.node('.replay-browser-player-loading').hidden,true,ui.node('.replay-browser-player-loading').textContent);
    assert.equal(ui.node('[data-replay-action="video"]').disabled,false);
    ui.action('video');ui.action('video');
    assert.equal(resumes,1);
    assert.equal(ui.node('[data-replay-action="cancel-video"]').hidden,false);
    audio.resolve();await flush();
    assert.equal(video.recordings.length,1);
    ui.action('cancel-video');await flush();
    assert.equal(video.recordings[0].stream.getTracks()[0].stops,1);
    assert.equal(video.frames.size,0);
  } finally {control.dispose();audio.resolve();await flush();time.restore();}
});

test('cancelling video preparation prevents a delayed audio result from starting a recorder',async t=>{
  const time=clock(),ui=dom(),video=videoFixture(t,ui),audio=pending();
  const control=mountReplayBrowser(ui.host,{record:record(),api:async()=>{throw new Error('No gameplay request allowed');},loadScene:video.loadScene,onAudioResume:()=>audio.promise});
  try {
    await control.ready;ui.action('video');ui.action('cancel-video');
    audio.resolve();await flush();
    assert.equal(video.recordings.length,0);
    assert.equal(ui.node('[data-replay-action="cancel-video"]').hidden,true);
  } finally {control.dispose();audio.resolve();await flush();time.restore();}
});

test('a cancelled audio preparation failure cannot cancel a newer video capture',async t=>{
  const time=clock(),ui=dom(),video=videoFixture(t,ui),first=pending(),second=pending(),errors=[];let resumes=0;
  const control=mountReplayBrowser(ui.host,{record:record(),api:async()=>{throw new Error('No gameplay request allowed');},loadScene:video.loadScene,onAudioResume:()=>++resumes===1?first.promise:second.promise,onError:error=>errors.push(error)});
  try {
    await control.ready;ui.action('video');ui.action('cancel-video');ui.action('video');
    second.resolve();await flush();
    assert.equal(video.recordings.length,1);
    first.reject(new Error('old audio failure'));await flush();
    assert.equal(video.recordings[0].state,'recording');
    assert.equal(video.recordings[0].stream.getTracks()[0].stops,0);
    assert.equal(errors.length,0);
    ui.action('cancel-video');await flush();
  } finally {control.dispose();first.resolve();second.resolve();await flush();time.restore();}
});

test('cancelled directory video preparation remains paused when its scene and audio finish loading',async t=>{
  const time=clock(),ui=dom(),video=videoFixture(t,ui),scene=pending(),audio=pending();
  const control=mountReplayBrowser(ui.host,{api:async path=>path==='/api/replays'?{items:[item('A')]}:record(),loadScene:()=>scene.promise,onAudioResume:()=>audio.promise});
  try {
    await control.ready;ui.rows[0].focus();await flush();ui.action('video');ui.action('cancel-video');
    assert.equal(ui.node('[data-replay-action="toggle"]').textContent,'播放');
    scene.resolve(await video.loadScene());await flush();
    assert.equal(ui.node('.replay-browser-player-loading').hidden,true);
    assert.equal(ui.node('[data-replay-action="toggle"]').textContent,'播放');
    assert.equal(time.timers.size,0);
    audio.resolve();await flush();
    assert.equal(video.recordings.length,0);
    assert.equal(ui.node('[data-replay-action="cancel-video"]').hidden,true);
  } finally {control.dispose();scene.resolve(await video.loadScene());audio.resolve();await flush();time.restore();}
});

test('directory video preparation keeps playback paused until recording starts',async t=>{
  const time=clock(),ui=dom(),video=videoFixture(t,ui),audio=pending();
  const control=mountReplayBrowser(ui.host,{api:async path=>path==='/api/replays'?{items:[item('A')]}:record(),loadScene:video.loadScene,onAudioResume:()=>audio.promise});
  try {
    await control.ready;ui.rows[0].focus();await flush();ui.action('video');await flush();
    assert.equal(ui.node('.replay-browser-player').hidden,false);
    assert.equal(video.recordings.length,0);
    assert.equal(ui.node('[data-replay-action="cancel-video"]').hidden,false);
    time.tick();time.tick();
    assert.equal(ui.node('[data-replay-action="toggle"]').textContent,'播放');
    assert.equal(ui.node('input[type="range"]').value,'0');
    audio.resolve();await flush();
    assert.equal(video.recordings.length,1);
    assert.equal(ui.node('input[type="range"]').value,'0');
    video.recordings[0].stop();await flush();
    assert.equal(ui.created.find(element=>element.name==='a')?.download,'我 vs 对手.webm');
    assert.equal(ui.node('.replay-browser-announcement').textContent,'回放视频已导出');
    assert.equal(video.frames.size,0);
  } finally {control.dispose();audio.resolve();await flush();time.restore();}
});

test('video preparation handles an already playing replay ending before audio is ready',async t=>{
  const time=clock(),ui=dom(),video=videoFixture(t,ui),audio=pending();
  const control=mountReplayBrowser(ui.host,{record:record(),api:async()=>{throw new Error('No gameplay request allowed');},loadScene:video.loadScene,onAudioResume:()=>audio.promise});
  try {
    await control.ready;ui.action('video');time.tick();time.tick();
    assert.equal(ui.node('.replay-browser-announcement').textContent,'回放已播放完毕');
    assert.doesNotThrow(()=>time.tick());
    assert.equal(video.recordings.length,0);
    audio.resolve();await flush();
    assert.equal(video.recordings.length,1);
    assert.equal(ui.node('input[type="range"]').value,'0');
    ui.action('cancel-video');await flush();
  } finally {control.dispose();audio.resolve();await flush();time.restore();}
});

test('video capture waits for changing presentation tails in wall time and retains its minimum capture padding',async t=>{
  const time=clock(),ui=dom(),video=videoFixture(t,ui);let duration=0,lifeDuration=0,busy=false,shared;
  const control=mountReplayBrowser(ui.host,{record:record(),api:async()=>{throw new Error('No gameplay request allowed');},
    loadSummonItems:async()=>[],mountCutins(){return {get busy(){return busy;},update(){},dispose(){}};},
    loadScene:async()=>{
      const module=await video.loadScene();
      return {mountDuelScene(host,options){
        shared=options.presentationClock;const scene=module.mountDuelScene(host,options);
        scene.update=(frame,meta)=>{if(!meta.seek&&frame.revision===3){duration=1500;lifeDuration=1800;}};
        Object.defineProperties(scene,{pendingPresentationDuration:{get:()=>duration},pendingLifePointDuration:{get:()=>lifeDuration}});
        return scene;
      }};
    }});
  try {
    await control.ready;ui.action('video');await flush();
    assert.equal(shared.speed,DEFAULT_DUEL_PRESENTATION_SPEED,'video export resets to the faster normal baseline');
    time.tick();time.tick();
    assert.equal(ui.node('input[type="range"]').value,'2');assert.equal(video.recordings[0].state,'recording');
    assert.equal([...time.timers.values()][0].delay,1800/DEFAULT_DUEL_PRESENTATION_SPEED+400);
    duration=900;lifeDuration=750;time.tick();
    assert.equal(video.recordings[0].state,'recording','capture cannot end while the scene still reports a tail');
    assert.equal([...time.timers.values()][0].delay,900/DEFAULT_DUEL_PRESENTATION_SPEED+400);
    duration=lifeDuration=0;busy=true;time.tick();
    assert.equal(video.recordings[0].state,'recording','a pending cutin still holds the capture');
    assert.equal([...time.timers.values()][0].delay,250+400,'the retry floor stays in wall milliseconds');
    busy=false;time.tick();await flush();
    assert.equal(video.recordings[0].state,'inactive');assert.equal(video.frames.size,0);
    assert.equal(ui.node('.replay-browser-announcement').textContent,'回放视频已导出');
  } finally {control.dispose();await flush();time.restore();}
});

test("replay mount and frame updates resolve the local theme while retaining explicit courts and recorded cards",async()=>{
  const cases=[
    {theme:"light",selected:"theme-default",expected:"light-court"},
    {theme:"classic",selected:"theme-default",expected:"duel-city"},
    {theme:"light",selected:"battle-academy",expected:"battle-academy"},
    {theme:"classic",selected:"ancient-egypt",expected:"ancient-egypt"},
    {theme:"light",recorded:"skyscraper",expected:"skyscraper"},
    {theme:"classic",selected:"light-court",expected:"duel-city"},
    {theme:"light",selected:"theme-default",enabled:false,expected:"light-court"},
  ];
  for(const {theme,selected,recorded,enabled=true,expected} of cases){
    const time=clock(),ui=dom({theme}),updates=[],scopes=[];let sceneOptions;
    const source=record();for(const frame of source.frames)frame.scene_id=recorded;
    const control=mountReplayBrowser(ui.host,{record:source,rendererOptions:scope=>{scopes.push(scope);return{...(selected?{scene_id:selected}:{}),scene_3d:enabled};},api:async()=>{throw new Error("No gameplay request allowed");},loadScene:async()=>({mountDuelScene(_host,options){sceneOptions=options;return{update(value,meta){updates.push({value,meta});},dispose(){}};}})});
    try{
      await control.ready;
      assert.equal(sceneOptions.sceneId,expected,`${theme}/${selected||recorded}: initial court`);
      assert.equal(updates[0].value.scene_id,expected,`${theme}/${selected||recorded}: first update cannot overwrite it`);
      assert.equal(updates[0].value.scene_enabled,enabled);
      assert.ok(scopes.every(scope=>scope.condition==="Replay"&&scope.player===0));
      assert.equal(control.seek(1),true);
      assert.equal(updates.at(-1).value.scene_id,expected);
      assert.equal(updates.at(-1).value.players[0].zones.hand[0].code,89631139);
      assert.equal(source.frames[1].scene_id,recorded,"rendering never rewrites the record");
      assert.equal(updates.at(-1).value.prompt,null);
      assert.deepEqual(updates.at(-1).value.selected_cards,[]);
    }finally{control.dispose();time.restore();}
  }
});

test("seeking or restarting a completed replay clears its stale completion announcement",async()=>{
  const time=clock(),ui=dom(),updates=[];
  const control=mountReplayBrowser(ui.host,{record:record(),api:async()=>{throw new Error("No gameplay request allowed");},loadScene:async()=>({mountDuelScene(){return{update(value){updates.push(value);},dispose(){}};}})});
  try{
    await control.ready;time.tick();time.tick();
    assert.equal(ui.node(".replay-browser-announcement").textContent,"回放已播放完毕");
    assert.equal(control.seek(0),true);
    assert.equal(ui.node(".replay-browser-announcement").textContent,"");
    assert.equal(updates.at(-1).revision,1);
    ui.action("toggle");time.tick();time.tick();
    assert.equal(ui.node(".replay-browser-announcement").textContent,"回放已播放完毕");
    ui.action("toggle");
    assert.equal(ui.node(".replay-browser-announcement").textContent,"");
    assert.equal(updates.at(-1).revision,1);
  }finally{control.dispose();time.restore();}
});

test("replay HUD immediate hints follow playback completion and both log controls",async()=>{
  const time=clock(),ui=dom({theme:"light"});
  const control=mountReplayBrowser(ui.host,{record:record(),api:async()=>{throw new Error("No gameplay request allowed");},loadScene:async()=>({mountDuelScene(){return{update(){},dispose(){}};}})});
  const expectLabel=(name,label)=>{
    const button=ui.node(`[data-duel-${name}]`);
    assert.equal(button.title,label);
    assert.equal(button.attributes.get("aria-label"),label);
    assert.equal(button.querySelector(".native-hud-tooltip").textContent,label);
  };
  try{
    await control.ready;
    expectLabel("playback","暂停回放");expectLabel("log","查看回放日志");
    ui.node('[data-duel-playback]').click();expectLabel("playback","继续回放");
    ui.node('[data-duel-playback]').click();expectLabel("playback","暂停回放");
    time.tick();time.tick();expectLabel("playback","重新播放");
    ui.node('[data-duel-playback]').click();expectLabel("playback","暂停回放");
    ui.node('[data-duel-log]').click();expectLabel("log","收起回放日志");
    ui.action("close-log");expectLabel("log","查看回放日志");
    ui.node('[data-duel-log]').click();expectLabel("log","收起回放日志");
    ui.node('[data-duel-log]').click();expectLabel("log","查看回放日志");
  }finally{control.dispose();time.restore();}
});

test("saving replay graphics uses the same resolved court and scene visibility as frame playback",async()=>{
  const time=clock(),ui=dom({theme:"light"}),updates=[];
  let preferences={client_settings:{scene_id:"theme-default",scene_3d:true}};
  const control=mountReplayBrowser(ui.host,{record:record(),getPreferences:()=>preferences,
    rendererOptions:()=>preferences.client_settings,
    savePreferences:async payload=>{preferences=payload;return payload;},
    api:async()=>{throw new Error("No gameplay request allowed");},
    loadScene:async()=>({mountDuelScene(){return{update(value){updates.push(value);},dispose(){}};}})});
  try{
    await control.ready;assert.equal(updates[0].scene_id,"light-court");
    ui.node('[data-duel-settings]').click();
    const host=ui.node('.replay-native-settings'),court=ui.node('settings-court');court.dataset.nativeSetting='scene_id';court.value='ancient-egypt';host.emit('change',court);
    const enabled=ui.node('settings-scene-enabled');enabled.dataset.nativeSetting='scene_3d';enabled.checked=false;host.emit('change',enabled);
    const save=ui.node('settings-save');save.dataset.nativeSave='';save.closest=selector=>selector==='button'?save:null;save.parent=host;host.emit('click',save);for(let i=0;i<4;i++)await flush();
    assert.equal(ui.node('.replay-browser-dialog-layer').hidden,true);
    assert.equal(updates.at(-1).scene_id,'ancient-egypt');assert.equal(updates.at(-1).scene_enabled,false);
    control.seek(1);assert.equal(updates.at(-1).scene_id,'ancient-egypt');assert.equal(updates.at(-1).scene_enabled,false);
  }finally{control.dispose();time.restore();}
});

test("native replay HUD shares Core scaling and one continuous clock across playback, scene and cutins",async()=>{
  const time=clock(),ui=dom({stageWidth:2560,stageHeight:1606.22568}),updates=[],held=[];let sceneOptions,cutinOptions,busy=false;
  const source=record();source.frames[0].players[0].appearance={face:{image:'/recorded-face.png'},frame:{image:'/recorded-frame.png'}};
  const control=mountReplayBrowser(ui.host,{record:source,api:async()=>{throw new Error('No gameplay API allowed');},rendererOptions:()=>({presentation:{speed:2.5}}),loadSummonItems:async()=>[],mountCutins(_host,options){cutinOptions=options;return{get busy(){return busy;},update(){},dispose(){}};},loadScene:async()=>({mountDuelScene(_host,options){sceneOptions=options;return{update(frame,meta){updates.push({frame,meta});},setInfoHeld(value){held.push(value);},dispose(){}};}})});
  try{
    await control.ready;
    const player=ui.node('.replay-browser-player');
    assert.equal([...ui.root.innerHTML.matchAll(/data-duel-control="/g)].length,6);assert.doesNotMatch(ui.root.innerHTML,/data-duel-timing/);
    assert.ok(Math.abs(Number(player.style['--duel-hud-scale'])-1606.22568/1080)<.000001);
    assert.match(ui.node('.replay-browser-player-hud').innerHTML,/native-lp near/);assert.match(ui.node('.replay-browser-player-hud').innerHTML,/recorded-face.png/);assert.match(ui.node('.replay-browser-player-hud').innerHTML,/recorded-frame.png/);
    assert.equal(sceneOptions.presentationClock,cutinOptions.presentationClock);const shared=sceneOptions.presentationClock;
    assert.equal(shared.speed,DEFAULT_DUEL_PRESENTATION_SPEED);assert.equal(ui.node('select').value,'1');
    const before=updates.length;time.advance(400);ui.node('[data-duel-speed]').click();assert.equal(shared.speed,DEFAULT_DUEL_PRESENTATION_SPEED*2.5);assert.equal(shared.now(),600);assert.equal(updates.length,before);
    assert.ok(Math.abs([...time.timers.values()][0].delay-400/(DEFAULT_DUEL_PRESENTATION_SPEED*2.5))<.01,'only remaining 400 presentation milliseconds accelerate');
    time.advance(80);ui.node('[data-duel-speed]').click();assert.equal(shared.speed,DEFAULT_DUEL_PRESENTATION_SPEED);assert.equal(shared.now(),900);assert.ok(Math.abs([...time.timers.values()][0].delay-100/DEFAULT_DUEL_PRESENTATION_SPEED)<.01);
    busy=true;time.tick();assert.equal(updates.length,before,'unfinished cutins gate the next recorded frame');busy=false;time.tick();assert.equal(updates.at(-1).frame.revision,2);assert.equal(updates.at(-1).frame.playback_speed,1);
    ui.node('[data-duel-playback]').click();assert.equal(shared.paused,true);assert.equal(time.timers.size,0);const pausedAt=shared.now();time.advance(300);assert.equal(shared.now(),pausedAt+300*DEFAULT_DUEL_PRESENTATION_SPEED,'current animation clock keeps running while queue is paused');
    ui.node('[data-duel-info]').emit('pointerdown',undefined,{button:0});ui.node('[data-duel-info]').emit('pointerup');assert.deepEqual(held,[true,false]);
    ui.node('[data-duel-log]').click();assert.equal(ui.node('.replay-native-log').hidden,false);assert.match(ui.node('.native-log-reader').innerHTML,/第 2 步/);
    ui.action('tools');assert.equal(ui.node('.replay-browser-play-buttons').hidden,false);assert.equal(ui.node('[data-replay-action="tools"]').attributes.get('aria-expanded'),'true');
    control.dispose();assert.equal(shared.setSpeed(2),false);ui.node('[data-duel-playback]').click();assert.equal(time.timers.size,0);
  }finally{control.dispose();time.restore();}
});

test("native replay settings and attached effects stay read-only and stale cards cannot replace a closed dialog",async()=>{
  const time=clock(),ui=dom(),requests=[],saved=[],waiting=pending();const source=record();source.frames[0].attached_effects=[{code:1}];
  const control=mountReplayBrowser(ui.host,{record:source,getPreferences:()=>({client_settings:{ReplayAcc:2.5}}),savePreferences:async payload=>{saved.push(payload);return payload;},api:path=>{requests.push(path);return waiting.promise;},loadScene:async()=>({mountDuelScene(){return{update(){},dispose(){}};}})});
  try{
    await control.ready;ui.node('[data-duel-settings]').click();assert.equal(ui.node('.replay-browser-dialog-layer').hidden,false);assert.match(ui.node('.replay-native-settings').innerHTML,/画面与声音/);
    const host=ui.node('.replay-native-settings'),category=ui.node('settings-duel');category.dataset.nativeCategory='duel';category.closest=selector=>selector==='button'?category:null;category.parent=host;host.emit('click',category);assert.match(host.innerHTML,/data-native-setting="ReplayAcc"/);
    const rate=ui.node('settings-rate');rate.dataset.nativeSetting='ReplayAcc';rate.value='3.5';host.emit('input',rate);
    const save=ui.node('settings-save');save.dataset.nativeSave='';save.closest=selector=>selector==='button'?save:null;save.parent=host;host.emit('click',save);for(let i=0;i<4;i++)await flush();assert.equal(saved.length,1);assert.equal(saved[0].client_settings.ReplayAcc,3.5);assert.equal(ui.node('.replay-browser-dialog-layer').hidden,true);
    ui.node('[data-duel-effects]').click();assert.deepEqual(requests,['/api/cards/1']);ui.action('dialog-cancel');const before=ui.node('.replay-browser-dialog').innerHTML;
    waiting.resolve({code:1,name:'late effect',desc:'old reading'});await flush();assert.equal(ui.node('.replay-browser-dialog').innerHTML,before);assert.equal(ui.node('.replay-browser-dialog-layer').hidden,true);
    assert.ok(!requests.some(path=>path.includes('/duels/')));
  }finally{control.dispose();time.restore();}
});

test("replay settings Tab traverses scene selects and wraps only enabled dialog controls", async () => {
  const time = clock(), ui = dom();
  const control = mountReplayBrowser(ui.host, {
    record: record(),
    api: async () => { throw new Error('No gameplay request allowed'); },
    loadScene: async () => ({ mountDuelScene() { return { update() {}, dispose() {} }; } }),
  });
  try {
    await control.ready;
    ui.node('[data-duel-settings]').click();
    assert.match(ui.node('.replay-native-settings').innerHTML, /<select[^>]*data-native-setting="scene_id"/);
    const form = ui.node('.replay-browser-dialog'),
      first = ui.doc.createElement('button'), sceneSelect = ui.doc.createElement('select'),
      input = ui.doc.createElement('input'), last = ui.doc.createElement('button'),
      disabledSelect = ui.doc.createElement('select');
    disabledSelect.disabled = true;
    for (const element of [first, sceneSelect, input, last, disabledSelect]) form.appendChild(element);
    const tab = (element, shiftKey = false) => {
      element.focus();
      let prevented = false;
      ui.root.emit('keydown', element, { key: 'Tab', shiftKey, preventDefault() { prevented = true; } });
      return prevented;
    };
    assert.equal(tab(sceneSelect), false, 'Tab from the scene select must allow the next native control');
    assert.equal(ui.doc.activeElement, sceneSelect);
    assert.equal(tab(sceneSelect, true), false, 'Shift+Tab from the scene select must allow the previous control');
    assert.equal(tab(last), true);
    assert.equal(ui.doc.activeElement, first);
    assert.equal(tab(first, true), true);
    assert.equal(ui.doc.activeElement, last, 'disabled selects must not become the loop endpoint');
  } finally { control.dispose(); time.restore(); }
});

test("directory memory restores query, sort, selected detail, proportional scroll and focus without playing", async () => {
  const memory = {}, ui = dom(), requests = [];
  const items = [item("A", "其他"), item("B", "青眼 Z"), item("C", "青眼 A")];
  const api = async path => { requests.push(path); return path === "/api/replays" ? {items} : record(path.endsWith("B") ? "B" : "C", path.endsWith("B") ? "青眼 Z" : "青眼 A"); };
  const first = mountReplayBrowser(ui.host, {api, directoryMemory:memory}); await first.ready;
  ui.rows.find(row => row.dataset.replayId === "B").focus(); await flush();
  const search = ui.node('input[type="search"]'); search.value = "青眼"; search.emit("input"); ui.action("sort");
  ui.rows.find(row => row.dataset.replayId === "B").focus();
  ui.node(".replay-browser-list").scrollTop = 240;
  const reader = ui.node(".replay-browser-reader"); reader.scrollHeight = 1200; reader.scrollTop = 500;
  first.dispose();
  assert.equal(memory.query, "青眼"); assert.equal(memory.sortByTime, false); assert.equal(memory.selectedId, "B"); assert.equal(memory.list.y, .3); assert.equal(memory.preview.y, .5);
  const nextUI = dom(); nextUI.doc.activeElement = ui.doc.activeElement;
  const second = mountReplayBrowser(nextUI.host, {api, directoryMemory:memory});
  nextUI.node(".replay-browser-list").scrollHeight = 1600; nextUI.node(".replay-browser-list").clientHeight = 400;
  nextUI.node(".replay-browser-reader").scrollHeight = 1800; nextUI.node(".replay-browser-reader").clientHeight = 300;
  await second.ready;
  assert.equal(second.directoryMemory, memory); assert.equal(nextUI.node('input[type="search"]').value, "青眼"); assert.deepEqual(nextUI.rows.map(row => row.dataset.replayId), ["C","B"]);
  assert.equal(nextUI.doc.activeElement.dataset.replayId, "B"); assert.equal(nextUI.node(".replay-browser-list").scrollTop, 360); assert.equal(nextUI.node(".replay-browser-reader").scrollTop, 750);
  assert.match(nextUI.node(".replay-browser-preview").innerHTML, /青眼 Z/); assert.equal(nextUI.node(".replay-browser-player").hidden, true); assert.equal(requests.filter(path => path.endsWith("/B")).length, 2);
  assert.deepEqual(Object.keys(memory).sort(), ["focus","list","preview","query","selectedId","sortByTime"]); second.dispose();
});

test("directory scroll resets on query and sorting changes while preview scroll follows the selected record", async () => {
  const memory = {}, ui = dom(), control = mountReplayBrowser(ui.host, {directoryMemory:memory,api:async path => path === "/api/replays" ? {items:[item("A","Alpha"),item("B","Beta")]} : record(path.endsWith("A") ? "A" : "B")}); await control.ready;
  ui.rows[0].focus(); await flush(); ui.node(".replay-browser-list").scrollTop=400; ui.node(".replay-browser-reader").scrollTop=300;
  ui.action("sort"); assert.equal(ui.node(".replay-browser-list").scrollTop,0); assert.equal(ui.node(".replay-browser-reader").scrollTop,300);
  ui.node(".replay-browser-list").scrollTop=100; await control.refresh(); assert.equal(ui.node(".replay-browser-list").scrollTop,100); assert.equal(ui.node(".replay-browser-reader").scrollTop,300);
  const search=ui.node('input[type="search"]'); search.value="Beta"; search.emit("input"); assert.equal(memory.selectedId,null); assert.equal(memory.preview.id,null); assert.equal(ui.node(".replay-browser-list").scrollTop,0);
  ui.rows[0].focus(); await flush(); assert.equal(memory.selectedId,"B"); assert.equal(ui.node(".replay-browser-reader").scrollTop,0);
  ui.node(".replay-browser-list").scrollTop=180;search.value=" Beta ";search.emit("input");assert.equal(ui.node(".replay-browser-list").scrollTop,180);assert.equal(memory.query," Beta ");control.dispose();
});

test("deleted or filtered remembered selections are cleared before requesting details", async () => {
  for (const query of ["","Beta"]) {
    const memory={query,sortByTime:true,selectedId:"A",preview:{id:"A",y:.8},focus:{kind:"row",id:"A"}}, ui=dom(),requests=[];
    const control=mountReplayBrowser(ui.host,{directoryMemory:memory,api:async path=>{requests.push(path);return {items:query?[item("A","Alpha"),item("B","Beta")]:[item("B","Beta")]};}});await control.ready;
    assert.deepEqual(requests,["/api/replays"]);assert.equal(memory.selectedId,null);assert.equal(memory.preview.id,null);assert.match(ui.node(".replay-browser-preview").innerHTML,/尚未选中|暂无匹配/);control.dispose();
  }
});

test("a disposed directory's late detail cannot overwrite memory belonging to its replacement", async () => {
  const memory={},oldUI=dom(),detail=pending();
  const old=mountReplayBrowser(oldUI.host,{directoryMemory:memory,api:async path=>path==="/api/replays"?{items:[item("A","Alpha")]}:detail.promise});await old.ready;oldUI.rows[0].focus();old.dispose();
  const nextUI=dom(),next=mountReplayBrowser(nextUI.host,{directoryMemory:memory,api:async()=>({items:[item("B","Beta")]} )});await next.ready;
  const saved=JSON.stringify(memory);detail.resolve(record("A","stale"));await flush();assert.equal(JSON.stringify(memory),saved);assert.equal(memory.selectedId,null);assert.doesNotMatch(nextUI.node(".replay-browser-preview").innerHTML,/stale/);next.dispose();
});

test("a disposed directory's late listing cannot restore its old query or selected record", async () => {
  const memory={query:"Alpha",selectedId:"A"},oldUI=dom(),listing=pending();
  const old=mountReplayBrowser(oldUI.host,{directoryMemory:memory,api:()=>listing.promise});old.dispose();
  const nextUI=dom(),next=mountReplayBrowser(nextUI.host,{directoryMemory:memory,api:async path=>path==="/api/replays"?{items:[item("B","Beta")]}:record("B","Beta")});
  const search=nextUI.node('input[type="search"]');search.focus();search.value="Beta";search.emit("input");await next.ready;nextUI.rows[0].focus();await flush();
  const saved=JSON.stringify(memory);listing.resolve({items:[item("A","Alpha")]});await old.ready;
  assert.equal(JSON.stringify(memory),saved);assert.equal(memory.query,"Beta");assert.equal(memory.selectedId,"B");assert.match(nextUI.node(".replay-browser-preview").innerHTML,/Beta/);next.dispose();
});

test("typing during directory loading preserves the new query, caret and focus over saved state", async () => {
  const memory={query:"old",selectedId:"A",focus:{kind:"row",id:"A"}},ui=dom(),listing=pending();
  const control=mountReplayBrowser(ui.host,{directoryMemory:memory,api:()=>listing.promise});
  const search=ui.node('input[type="search"]');search.focus();search.value="new";search.setSelectionRange(2,2);search.emit("input");
  listing.resolve({items:[item("A","old"),item("B","new")]});await control.ready;
  assert.equal(memory.query,"new");assert.equal(memory.selectedId,null);assert.equal(ui.doc.activeElement,search);assert.equal(search.selectionStart,2);assert.deepEqual(ui.rows.map(row=>row.dataset.replayId),["B"]);control.dispose();
});

test("hover previews a replay and repainting an older focused row cannot reverse the selection", async () => {
  const memory={},ui=dom(),requests=[];
  const control=mountReplayBrowser(ui.host,{directoryMemory:memory,api:async path=>{requests.push(path);return path==="/api/replays"?{items:[item("A","Alpha"),item("B","Beta")]}:record(path.endsWith("A")?"A":"B",path.endsWith("A")?"Alpha":"Beta");}});await control.ready;
  ui.rows[0].focus();await flush();ui.root.emit("pointerover",ui.rows[1]);await flush();assert.equal(memory.selectedId,"B");await control.refresh();assert.equal(memory.selectedId,"B");assert.match(ui.node(".replay-browser-preview").innerHTML,/Beta/);assert.equal(requests.filter(path=>path.endsWith("/A")).length,1);control.dispose();
});

test("teaching replay ignores directory memory and standalone visible card details use complete native facts", async () => {
  const memory={query:"keep",selectedId:"private-record"},before=JSON.stringify(memory),ui=dom();let sceneOptions;
  const detail={code:89631139,name:"融合",desc:"完整卡文",type:0x4000001,attribute:16,race:0x2000,atk:2300,link_marker:0x140};
  const control=mountReplayBrowser(ui.host,{directoryMemory:memory,record:record(),api:async()=>detail,loadScene:async()=>({mountDuelScene(_host,options){sceneOptions=options;return {update(){},dispose(){}};}})});await control.ready;
  assert.equal(control.directoryMemory,null);assert.equal(JSON.stringify(memory),before);
  await sceneOptions.onCard({code:detail.code},{});const markup=ui.node(".replay-browser-card").innerHTML;
  assert.match(markup,/龙族/);assert.match(markup,/连接箭头/);assert.match(markup,/LINK-2/);assert.match(markup,/ATK 2300/);assert.match(markup,/↖ ↗/);assert.match(markup,/data-user-content>融合/);assert.match(markup,/完整卡文/);assert.doesNotMatch(markup,/\[object Object\]|DEF /);
  control.dispose();assert.equal(JSON.stringify(memory),before);
});

test("replay grave inspection follows the current native effect without cancelling visible details or other lists",async()=>{
  const time=clock(),ui=dom(),source=record(),detail=pending();let sceneOptions;
  for(const [index,value] of source.frames.entries()) {
    value.board.cannot_check_grave=index===1;
    value.players[0].zones.grave=[{code:89631139,location:16,sequence:0,name:'青眼白龙'}];
    value.players[0].zones.extra=[{code:89631139,location:64,sequence:0,name:'青眼白龙'}];
  }
  const control=mountReplayBrowser(ui.host,{record:source,api:()=>detail.promise,loadScene:async()=>({mountDuelScene(_host,options){sceneOptions=options;return {update(){},dispose(){}};}})});
  try {
    await control.ready;const panel=ui.node('.replay-browser-card'),grave={player:0,zone:'grave',location:16};
    sceneOptions.onZone(grave);assert.equal(panel.hidden,false);assert.match(panel.innerHTML,/墓地/);
    assert.match(panel.innerHTML,/<img src="\/card-image\/89631139\?width=352"[^>]+decoding="async"/);
    control.seek(1);assert.equal(panel.hidden,true);assert.equal(panel.innerHTML,'','seeking invalidates the old frame list');
    sceneOptions.onZone(grave);assert.equal(panel.hidden,true);assert.equal(ui.node('.replay-browser-announcement').textContent,'现在不能查看此处的卡片。');
    const reading=sceneOptions.onCard({code:89631139},grave);assert.match(panel.innerHTML,/正在读取卡片/);
    sceneOptions.onZone(grave);assert.match(panel.innerHTML,/正在读取卡片/,'a denied list does not cancel the independent public card request');
    detail.resolve({code:89631139,name:'青眼白龙',desc:'已公开卡文',type:0x11,atk:3000,def:2500});await reading;
    assert.equal(panel.hidden,false);assert.match(panel.innerHTML,/已公开卡文/);
    assert.match(panel.innerHTML,/<img src="\/card-image\/89631139"/);
    assert.doesNotMatch(panel.innerHTML,/width=352/);
    const markup=panel.innerHTML;sceneOptions.onZone(grave);assert.equal(panel.innerHTML,markup);
    sceneOptions.onZone({player:0,zone:'extra',location:64});assert.match(panel.innerHTML,/额外卡组/);
    sceneOptions.onZone(grave);assert.match(panel.innerHTML,/额外卡组/,'the native restriction does not close unrelated lists');
    control.seek(2);sceneOptions.onZone(grave);assert.match(panel.innerHTML,/墓地/);
    control.dispose();const disposedMarkup=panel.innerHTML;sceneOptions.onZone(grave);assert.equal(panel.innerHTML,disposedMarkup);
  }finally {control.dispose();time.restore();}
});

test("supplied teaching replay autoplays without directory requests and returns once to the tutorial", async () => {
  const time = clock(), ui = dom(), updates = [], requests = [];
  let closed = 0, disposed = 0, control;
  try {
    control = mountReplayBrowser(ui.host, {
      api: async (path) => { requests.push(path); throw new Error("Unexpected request"); },
      record: { ...record(), name: "青眼教学" },
      onClose: () => closed++,
      loadScene: async () => ({ mountDuelScene() { return {
        update: (value) => updates.push(value), dispose: () => disposed++,
      }; } }),
    });
    await control.ready;
    assert.deepEqual(requests, []);
    assert.equal(ui.node(".replay-browser-directory").hidden, true);
    assert.equal(ui.node(".replay-browser-player").hidden, false);
    assert.equal(ui.node(".replay-browser-play-title").textContent, "青眼教学");
    assert.match(ui.root.innerHTML, /返回教程/);
    assert.equal(updates[0].revision, 1);
    assert.equal(time.timers.size, 1);
    await control.refresh();
    assert.deepEqual(requests, []);
    ui.root.emit("keydown", ui.root, { key: "Escape" });
    ui.action("close");
    assert.equal(closed, 1);
    assert.equal(disposed, 1);
    assert.equal(time.timers.size, 0);
    assert.equal(ui.node(".replay-browser-directory").hidden, true);
    control.dispose();
    assert.equal(closed, 1);
    assert.equal(disposed, 1);
  } finally { control?.dispose(); time.restore(); }
});

test('replay LP labels start from presented digits and update only the active playback HUD during native counting',async()=>{
  const time=clock(),ui=dom(),sounds=[];let options,control,audioResets=0;
  try {
    control=mountReplayBrowser(ui.host,{record:record(),onSound:(...args)=>sounds.push(args),onAudioReset:()=>audioResets++,api:async()=>{throw new Error('Unexpected request');},loadScene:async()=>({mountDuelScene(_host,value){options=value;return {update(){},dispose(){},presentedLifePoints:[7562,4000]};}})});
    await control.ready;
    assert.match(ui.node('.replay-browser-player-hud').innerHTML,/>7562<\/b>/);
    options.onLifePointsChange([7375,4000],[{scale:1.3,color:'#D2F7FF',delta:500,progress:.5},{scale:1,color:'#FFFFFF',delta:0,progress:1}]);
    const label=ui.node('[data-replay-lp="0"]');assert.equal(label.textContent,'7375');assert.equal(label.style.transform,'scale(1.3)');assert.equal(label.style.color,'#D2F7FF');
    const beforeEnd=audioResets;time.tick();time.tick();assert.equal(audioResets,beforeEnd);
    options.onSound('damage',{id:1,player:0});assert.equal(sounds.length,1,'natural completion retains the last delayed LP count sound');
    control.seek(1);options.onSound('damage',{id:2,player:0});assert.equal(sounds.length,1,'manual seeking suppresses stale delayed audio');
    ui.action('close');options.onLifePointsChange([7500,4000],[]);assert.equal(label.textContent,'7375');
  } finally {control?.dispose();time.restore();}
});

test("teaching chapters map raw frames accurately, ignore invalid mappings and seek without timers", async () => {
  const time = clock(), ui = dom(), updates = [];
  let control;
  try {
    control = mountReplayBrowser(ui.host, {
      api: async () => { throw new Error("Unexpected request"); },
      record: { ...record(), frames: [frame(1), {}, frame(2), frame(3), frame(4)], steps: [
        {title: "起手", frame_index: 0}, {title: "<展开>", frame_index: 2},
        {title: "坏帧", frame_index: 1}, {title: "超出", frame_index: 12},
        {title: "字符串", frame_index: "3"}, {title: "终场", frame_index: 4},
      ] },
      initialStep: 1,
      loadScene: async () => ({ mountDuelScene() { return {
        update: (value, options) => updates.push({ value, options }), dispose() {},
      }; } }),
    });
    await control.ready;
    assert.equal(updates[0].value.revision, 2);
    const chapters = ui.node(".replay-browser-chapter-select");
    assert.match(chapters.innerHTML, /&lt;展开&gt;/);
    assert.doesNotMatch(chapters.innerHTML, /坏帧|超出|字符串/);
    assert.equal(chapters.value, "1");
    assert.equal(time.timers.size, 1);
    chapters.value = "5";
    chapters.emit("change");
    assert.equal(updates.at(-1).value.revision, 4);
    assert.equal(updates.at(-1).options.seek, true);
    assert.equal(chapters.value, "5");
    assert.equal(time.timers.size, 0);
    assert.equal(control.jumpStep(0), true);
    assert.equal(updates.at(-1).value.revision, 1);
    assert.equal(control.jumpStep(2), false);
    assert.equal(control.seek(20), false);
    assert.equal(control.seek(NaN), false);
    assert.equal(control.seek(2), true);
    assert.equal(updates.at(-1).value.revision, 3);
  } finally { control?.dispose(); time.restore(); }
});

test("empty teaching replay retains a return control and a scene loading after closing cannot mount", async () => {
  const emptyUI = dom();
  let closeCount = 0, mounts = 0;
  const empty = mountReplayBrowser(emptyUI.host, {
    api: async () => { throw new Error("Unexpected request"); },
    record: { ...record(), frames: [] }, onClose: () => closeCount++,
    loadScene: async () => { mounts++; },
  });
  await empty.ready;
  assert.equal(emptyUI.node(".replay-browser-player").hidden, false);
  assert.match(emptyUI.node(".replay-browser-player-loading").textContent, /没有可播放/);
  assert.equal(emptyUI.node(".replay-browser-step").textContent, "0 / 0 步");
  assert.equal(mounts, 0);
  emptyUI.action("close");
  assert.equal(closeCount, 1);
  empty.dispose();
  const ui = dom(), module = pending();
  const loading = mountReplayBrowser(ui.host, {
    api: async () => { throw new Error("Unexpected request"); }, record: record(),
    loadScene: () => module.promise, onClose: () => closeCount++,
  });
  ui.action("close");
  module.resolve({ mountDuelScene() { mounts++; return { update() {}, dispose() {} }; } });
  await loading.ready;
  assert.equal(mounts, 0);
  assert.equal(closeCount, 2);
  assert.equal(ui.node(".replay-browser-directory").hidden, true);
  loading.dispose();
});

test("a slower record request cannot overwrite the next selection or a cleared search", async () => {
  const ui = dom(),
    a = pending(),
    b = pending();
  const control = mountReplayBrowser(ui.host, {
    api: (path) =>
      path === "/api/replays"
        ? Promise.resolve({ items: [item("A"), item("B")] })
        : path.endsWith("/A")
          ? a.promise
          : b.promise,
  });
  await control.ready;
  ui.root.emit("click", ui.rows[0]);
  ui.root.emit("click", ui.rows[1]);
  b.resolve(record("B", "当前记录"));
  await flush();
  assert.match(ui.node(".replay-browser-preview").innerHTML, /当前记录/);
  a.resolve(record("A", "过期记录"));
  await flush();
  assert.doesNotMatch(ui.node(".replay-browser-preview").innerHTML, /过期记录/);
  const input = ui.node('input[type="search"]');
  input.value = "不存在";
  input.emit("input");
  assert.match(ui.node(".replay-browser-list").innerHTML, /没有符合条件/);
  assert.match(
    ui.node(".replay-browser-preview").innerHTML,
    /暂无匹配录像预览/,
  );
  control.dispose();
});

test("snapshot playback is read-only, seekable and stops on leaving the directory", async () => {
  const time = clock(),
    ui = dom(),
    updates = [],
    requests = [],
    sceneOptions = [];
  let disposed = 0;
  try {
    const control = mountReplayBrowser(ui.host, {
      userId: "self",
      api: async (path) => {
        requests.push(path);
        if (path === "/api/replays") return { items: [item("A")] };
        if (path === "/api/replays/A") return record();
        if (path === "/api/cards/89631139")
          return { name: "青眼白龙", type: 1, atk: 3000, def: 2500 };
        throw new Error("Unexpected request " + path);
      },
      loadScene: async () => ({
        mountDuelScene(host, options) {
          sceneOptions.push(options);
          return {
            canvas: { setAttribute() {} },
            update(value, options) {
              updates.push({ value, options });
            },
            dispose() {
              disposed++;
            },
          };
        },
      }),
    });
    await control.ready;
    ui.root.emit("click", ui.rows[0]);
    await flush();
    ui.action("play");
    await flush();
    assert.equal(ui.node(".replay-browser-player").hidden, false);
    assert.equal(updates[0].value.revision, 1);
    assert.equal(updates[0].options.seek, true);
    assert.equal(updates[0].value.prompt, null);
    assert.deepEqual(updates[0].value.selected_cards, []);
    assert.equal(updates[0].value.animations_enabled, false);
    assert.equal(time.timers.size, 1);
    time.tick();
    assert.equal(updates.at(-1).value.revision, 2);
    assert.equal(updates.at(-1).options.seek, false);
    ui.action("previous");
    assert.equal(updates.at(-1).value.revision, 1);
    assert.equal(updates.at(-1).options.seek, true);
    assert.equal(time.timers.size, 0);
    ui.action("toggle");
    time.tick();
    assert.equal(updates.at(-1).value.revision, 2);
    sceneOptions[0].onCard({ code: 0 });
    await flush();
    assert.equal(
      requests.some((path) => path === "/api/cards/0"),
      false,
    );
    await sceneOptions[0].onCard({ code: 89631139 });
    assert.equal(time.timers.size, 0);
    assert.match(ui.node(".replay-browser-card").innerHTML, /青眼白龙/);
    ui.action("toggle");
    const before = updates.length;
    ui.action("close");
    assert.equal(time.timers.size, 0);
    time.tick();
    assert.equal(updates.length, before);
    assert.equal(ui.node(".replay-browser-player").hidden, true);
    assert.equal(disposed, 1);
    assert.equal(
      requests.every(
        (path) =>
          path.startsWith("/api/replays") || path.startsWith("/api/cards/"),
      ),
      true,
    );
    control.dispose();
    assert.equal(disposed, 1);
  } finally {
    time.restore();
  }
});

test("range input seeks from frame 17 to 0 and 9 without pause overwriting the requested position", async () => {
  const time = clock(),
    ui = dom(),
    updates = [],
    recording = {
      ...record(),
      frames: Array.from({ length: 20 }, (_, index) => frame(index + 1)),
      frames_truncated: false,
    };
  let control;
  try {
    control = mountReplayBrowser(ui.host, {
      api: async (path) =>
        path === "/api/replays"
          ? { items: [{ ...item("A"), frame_count: 20 }] }
          : recording,
      loadScene: async () => ({
        mountDuelScene() {
          return {
            canvas: { setAttribute() {} },
            update(value, options) {
              updates.push({ value, options });
            },
            dispose() {},
          };
        },
      }),
    });
    await control.ready;
    ui.root.emit("click", ui.rows[0]);
    await flush();
    ui.action("play");
    await flush();
    for (let index = 0; index < 17; index++) time.tick();
    assert.equal(updates.at(-1).value.revision, 18);
    assert.equal(time.timers.size, 1);
    const progress = ui.node('input[type="range"]');
    assert.equal(progress.value, "17");
    progress.value = "0";
    progress.emit("input");
    assert.equal(updates.at(-1).value.revision, 1);
    assert.equal(updates.at(-1).options.seek, true);
    assert.equal(progress.value, "0");
    assert.equal(time.timers.size, 0);
    assert.equal(ui.node(".replay-browser-step").textContent, "1 / 20 步");
    for (let index = 0; index < 17; index++) ui.action("next");
    assert.equal(updates.at(-1).value.revision, 18);
    assert.equal(progress.value, "17");
    progress.value = "9";
    progress.emit("input");
    assert.equal(updates.at(-1).value.revision, 10);
    assert.equal(updates.at(-1).options.seek, true);
    assert.equal(progress.value, "9");
    assert.equal(time.timers.size, 0);
    assert.equal(ui.node(".replay-browser-step").textContent, "10 / 20 步");
  } finally {
    control?.dispose();
    time.restore();
  }
});

test("leaving while the scene module loads prevents an orphan WebGL scene", async () => {
  const ui = dom(),
    module = pending(),
    classes = new Set();
  let mounts = 0;
  ui.host.closest = (selector) =>
    selector === ".client-stage"
      ? {
          classList: {
            toggle: (name, value) =>
              value ? classes.add(name) : classes.delete(name),
          },
        }
      : null;
  const control = mountReplayBrowser(ui.host, {
    api: async (path) =>
      path === "/api/replays" ? { items: [item("A")] } : record(),
    loadScene: () => module.promise,
  });
  await control.ready;
  ui.root.emit("click", ui.rows[0]);
  await flush();
  ui.action("play");
  assert.ok(classes.has("in-replay"));
  control.dispose();
  assert.equal(classes.has("in-replay"), false);
  module.resolve({
    mountDuelScene() {
      mounts++;
      return { update() {}, dispose() {} };
    },
  });
  await flush();
  assert.equal(mounts, 0);
  assert.equal(ui.host.children.length, 0);
});

test("public logs stay readable when frames are unavailable and player names cannot inject markup", async () => {
  const ui = dom(),
    name = "<img src=x onerror=alert(1)>";
  const control = mountReplayBrowser(ui.host, {
    api: async (path) =>
      path === "/api/replays"
        ? { items: [{ ...item("A", name), frame_count: 0 }] }
        : {...record("A", name),frames:[]},
  });
  await control.ready;
  ui.root.emit("click", ui.rows[0]);
  await flush();
  const html = ui.node(".replay-browser-preview").innerHTML;
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /未保存可播放的场地过程/);
  assert.match(html, /对局日志/);
  assert.doesNotMatch(html, /data-replay-action="play"/);
  control.dispose();
});

test("custom replay names take precedence and rename updates the selected recording after confirmation", async () => {
  const ui = dom(),
    requests = [];
  let name = "我的回放";
  const control = mountReplayBrowser(ui.host, {
    api: async (path, method = "GET", body) => {
      requests.push({ path, method, body });
      if (path === "/api/replays") return { items: [{ ...item("A"), name }] };
      if (method === "PUT") {
        name = body.name;
        return { ...record(), name };
      }
      return { ...record(), name };
    },
  });
  await control.ready;
  assert.match(ui.node(".replay-browser-list").innerHTML, /我的回放/);
  ui.root.emit("click", ui.rows[0]);
  await flush();
  assert.match(ui.node(".replay-browser-preview").innerHTML, /我的回放/);
  ui.action("rename");
  assert.equal(ui.node(".replay-browser-dialog-layer").hidden, false);
  const input = ui.node("[data-replay-name]");
  assert.equal(input.value, "我的回放");
  input.value = "新的名称";
  assert.equal(
    requests.filter((request) => request.method === "PUT").length,
    0,
  );
  ui.action("dialog-confirm");
  await flush();
  assert.equal(
    requests.filter((request) => request.method === "PUT").length,
    1,
  );
  assert.deepEqual(
    requests.find((request) => request.method === "PUT"),
    { path: "/api/replays/A", method: "PUT", body: { name: "新的名称" } },
  );
  assert.equal(ui.node(".replay-browser-dialog-layer").hidden, true);
  assert.match(ui.node(".replay-browser-preview").innerHTML, /新的名称/);
  assert.match(
    ui.node(".replay-browser-preview").innerHTML,
    /data-replay-action="play"/,
  );
  assert.equal(ui.rows[0].attributes.get("aria-selected"), "true");
  const search = ui.node('input[type="search"]');
  search.value = "新的名称";
  search.emit("input");
  assert.equal(ui.rows.length, 1);
  control.dispose();
});

test("deletion requires confirmation, cancel sends nothing and a failed request remains retryable", async () => {
  const ui = dom(),
    requests = [],
    first = pending();
  let count = 0,
    exists = true;
  const control = mountReplayBrowser(ui.host, {
    api: (path, method = "GET", body) => {
      requests.push({ path, method, body });
      if (path === "/api/replays")
        return Promise.resolve({
          items: exists ? [{ ...item("A"), name: "要删除的回放" }] : [],
        });
      if (method === "DELETE") {
        count++;
        if (count === 1) return first.promise;
        exists = false;
        return Promise.resolve({ deleted: true });
      }
      return Promise.resolve({ ...record(), name: "要删除的回放" });
    },
  });
  await control.ready;
  ui.root.emit("click", ui.rows[0]);
  await flush();
  ui.action("delete");
  assert.match(ui.node(".replay-browser-dialog").innerHTML, /要删除的回放/);
  assert.equal(count, 0);
  ui.action("dialog-cancel");
  assert.equal(count, 0);
  assert.equal(ui.node(".replay-browser-dialog-layer").hidden, true);
  ui.action("delete");
  ui.action("dialog-confirm");
  ui.action("dialog-confirm");
  assert.equal(count, 1);
  first.reject(new Error("存储暂不可用"));
  await flush();
  assert.equal(ui.node(".replay-browser-dialog-layer").hidden, false);
  assert.equal(
    ui.node(".replay-browser-dialog-error").textContent,
    "存储暂不可用",
  );
  assert.equal(ui.rows.length, 1);
  ui.action("dialog-confirm");
  await flush();
  assert.equal(count, 2);
  assert.equal(ui.node(".replay-browser-dialog-layer").hidden, true);
  assert.equal(ui.rows.length, 0);
  assert.match(ui.node(".replay-browser-preview").innerHTML, /暂无录像预览/);
  assert.deepEqual(
    requests.find((request) => request.method === "DELETE").body,
    {},
  );
  control.dispose();
});

test("blank rename input is rejected and unnamed recordings use player names", async () => {
  const ui = dom(),
    requests = [];
  const control = mountReplayBrowser(ui.host, {
    api: async (path, method = "GET") => {
      requests.push(method);
      return path === "/api/replays"
        ? { items: [{ ...item("A", "甲"), name: "  " }] }
        : { ...record("A", "甲", false), name: "" };
    },
  });
  await control.ready;
  ui.root.emit("click", ui.rows[0]);
  await flush();
  assert.match(ui.node(".replay-browser-preview").innerHTML, /甲 vs 对手/);
  ui.action("rename");
  ui.node("[data-replay-name]").value = "   ";
  ui.action("dialog-confirm");
  await flush();
  assert.equal(requests.includes("PUT"), false);
  assert.equal(
    ui.node(".replay-browser-dialog-error").textContent,
    "请输入回放名称。",
  );
  ui.root.emit("keydown", ui.node("[data-replay-name]"), { key: "Escape" });
  assert.equal(ui.node(".replay-browser-dialog-layer").hidden, true);
  control.dispose();
});

test("disposing during rename cannot repaint or reload the previous account", async () => {
  const ui = dom(),
    mutation = pending();
  let loads = 0;
  const control = mountReplayBrowser(ui.host, {
    api: async (path, method = "GET") => {
      if (method === "PUT") return mutation.promise;
      if (path === "/api/replays") {
        loads++;
        return { items: [item("A")] };
      }
      return record();
    },
  });
  await control.ready;
  ui.root.emit("click", ui.rows[0]);
  await flush();
  ui.action("rename");
  ui.node("[data-replay-name]").value = "旧账号";
  ui.action("dialog-confirm");
  control.dispose();
  mutation.resolve({ name: "旧账号" });
  await flush();
  assert.equal(loads, 1);
  assert.equal(ui.host.children.length, 0);
});

test("manual replay retention persists across remounts and recent replays remain after unpinning in both themes", async () => {
  for (const theme of ["classic", "light"]) {
    let pinned = false;
    const requests = [], api = async (path, method = "GET", body) => {
      requests.push({ path, method, body });
      if (method === "PUT") pinned = body.pinned;
      return path === "/api/replays"
        ? { items: [{ ...item("A"), pinned, recent: true }], retention: { recent_limit: 10, pinned_limit: 10, pinned_count: Number(pinned) } }
        : { ...record(), pinned, recent: true };
    };
    const first = dom({ theme }), control = mountReplayBrowser(first.host, { api });
    await control.ready;
    first.rows[0].focus(); await flush();
    assert.match(first.node(".replay-browser-list").innerHTML, /自动保留最近 10 场 · 手动保留 0 \/ 10 场/);
    first.action("pin"); await flush();
    assert.equal(pinned, true);
    assert.deepEqual(requests.find(request => request.method === "PUT"), { path: "/api/replays/A", method: "PUT", body: { pinned: true } });
    assert.match(first.node(".replay-browser-list").innerHTML, /replay-browser-pin-badge/);
    assert.match(first.node(".replay-browser-list").innerHTML, /手动保留 1 \/ 10 场/);
    assert.match(first.node(".replay-browser-preview").innerHTML, /aria-pressed="true"/);
    control.dispose();
    const second = dom({ theme }), remount = mountReplayBrowser(second.host, { api });
    try {
      await remount.ready;
      second.rows[0].focus(); await flush();
      assert.match(second.node(".replay-browser-preview").innerHTML, /取消保留/);
      second.action("pin"); await flush();
      assert.equal(pinned, false);
      assert.equal(second.rows.length, 1);
      assert.doesNotMatch(second.node(".replay-browser-list").innerHTML, /replay-browser-pin-badge/);
      assert.match(second.node(".replay-browser-preview").innerHTML, /aria-pressed="false"/);
      assert.deepEqual(requests.filter(request => request.method === "PUT").at(-1).body, { pinned: false });
    } finally { remount.dispose(); }
  }
});

test("ten manually retained replays disable the eleventh while existing pins can be released", async () => {
  const ui = dom({ theme: "light" }), mutations = [], entries = [
    ...Array.from({ length: 10 }, (_, i) => ({ ...item(`P${i}`), pinned: true, recent: true })),
    { ...item("Z"), pinned: false, recent: true },
  ];
  const control = mountReplayBrowser(ui.host, { api: async (path, method = "GET", body) => {
    if (path === "/api/replays") return { items: entries };
    const value = entries.find(entry => path.endsWith(`/${entry.id}`));
    if (method === "PUT") { mutations.push(body); value.pinned = body.pinned; }
    return { ...record(value.id), pinned: value.pinned, recent: value.recent };
  } });
  try {
    await control.ready;
    ui.rows.find(row => row.dataset.replayId === "Z").focus(); await flush();
    assert.equal(ui.node('[data-replay-action="pin"]').disabled, true);
    assert.match(ui.node(".replay-browser-preview").innerHTML, /已保留 10 场，请先取消其它回放的保留/);
    ui.action("pin"); await flush();
    assert.equal(mutations.length, 0);
    ui.rows.find(row => row.dataset.replayId === "P0").focus(); await flush();
    assert.equal(ui.node('[data-replay-action="pin"]').disabled, false);
    ui.action("pin"); await flush();
    assert.deepEqual(mutations, [{ pinned: false }]);
    assert.match(ui.node(".replay-browser-list").innerHTML, /手动保留 9 \/ 10 场/);
    ui.rows.find(row => row.dataset.replayId === "Z").focus(); await flush();
    assert.equal(ui.node('[data-replay-action="pin"]').disabled, false);
  } finally { control.dispose(); }
});

test("unpinning an older replay explains immediate cleanup and removes its selection after server deletion", async () => {
  const ui = dom(), requests = [];
  let exists = true;
  const control = mountReplayBrowser(ui.host, { api: async (path, method = "GET", body) => {
    requests.push({ path, method, body });
    if (path === "/api/replays") return { items: exists ? [{ ...item("A"), pinned: true, recent: false }] : [] };
    if (method === "PUT") { exists = false; return { id: "A", pinned: false, deleted: true }; }
    return { ...record(), pinned: true, recent: false };
  } });
  try {
    await control.ready;
    ui.rows[0].focus(); await flush();
    assert.match(ui.node(".replay-browser-preview").innerHTML, /取消保留后会立即清理这场回放，战绩仍保留/);
    ui.action("pin"); await flush();
    assert.equal(ui.rows.length, 0);
    assert.match(ui.node(".replay-browser-preview").innerHTML, /暂无录像预览/);
    assert.match(ui.node(".replay-browser-list").innerHTML, /手动保留 0 \/ 10 场/);
    assert.deepEqual(requests.find(request => request.method === "PUT").body, { pinned: false });
    assert.equal(requests.some(request => request.method === "DELETE"), false);
  } finally { control.dispose(); }
});

test("repeated retention clicks send one mutation and a failed pin remains retryable", async () => {
  const ui = dom(), mutation = pending(), errors = [];
  let calls = 0, pinned = false;
  const control = mountReplayBrowser(ui.host, { onError: error => errors.push(error.message), api: async (path, method = "GET", body) => {
    if (path === "/api/replays") return { items: [{ ...item("A"), pinned, recent: true }] };
    if (method === "PUT") { if (++calls === 1) return mutation.promise; pinned = body.pinned; }
    return { ...record(), pinned, recent: true };
  } });
  try {
    await control.ready;
    ui.rows[0].focus(); await flush();
    ui.action("pin"); ui.action("pin");
    assert.equal(calls, 1);
    assert.equal(ui.node('[data-replay-action="pin"]').disabled, true);
    mutation.reject(new Error("存储 <暂不可用>")); await flush();
    assert.equal(ui.node('[data-replay-action="pin"]').disabled, false);
    assert.match(ui.node(".replay-browser-preview").innerHTML, /role="alert">存储 &lt;暂不可用&gt;/);
    assert.deepEqual(errors, ["存储 <暂不可用>"]);
    assert.doesNotMatch(ui.node(".replay-browser-list").innerHTML, /replay-browser-pin-badge/);
    ui.action("pin"); await flush();
    assert.equal(calls, 2);
    assert.match(ui.node(".replay-browser-preview").innerHTML, /已手动保留/);
    assert.doesNotMatch(ui.node(".replay-browser-preview").innerHTML, /暂不可用/);
  } finally { control.dispose(); }
});

test("a late retention response updates its replay without replacing another selected detail", async () => {
  const ui = dom(), mutation = pending();
  let pinned = false;
  const control = mountReplayBrowser(ui.host, { api: async (path, method = "GET") => {
    if (path === "/api/replays") return { items: [{ ...item("A"), pinned, recent: true }, { ...item("B"), pinned: false, recent: true }] };
    if (method === "PUT") return mutation.promise;
    return { ...record(path.endsWith("/A") ? "A" : "B", path.endsWith("/A") ? "甲" : "乙"), pinned: path.endsWith("/A") && pinned, recent: true };
  } });
  try {
    await control.ready;
    ui.rows.find(row => row.dataset.replayId === "A").focus(); await flush();
    ui.action("pin");
    ui.rows.find(row => row.dataset.replayId === "B").focus(); await flush();
    pinned = true;
    mutation.resolve({ ...record("A", "甲"), pinned: true, recent: true }); await flush();
    const preview = ui.node(".replay-browser-preview").innerHTML;
    assert.match(preview, /乙/);
    assert.doesNotMatch(preview, /甲/);
    assert.match(preview, /aria-pressed="false"/);
    assert.equal(ui.node('[data-replay-action="pin"]').disabled, false);
    assert.match(ui.node(".replay-browser-list").innerHTML, /replay-browser-pin-badge/);
  } finally { control.dispose(); }
});

test("a detail loaded before pin completion cannot undo the newly saved state", async () => {
  const ui = dom(), mutation = pending(), stale = pending();
  let pinned = false, reads = 0;
  const control = mountReplayBrowser(ui.host, { api: async (path, method = "GET") => {
    if (path === "/api/replays") return { items: [{ ...item("A"), pinned, recent: true }, { ...item("B"), pinned: false, recent: true }] };
    if (method === "PUT") return mutation.promise;
    if (path.endsWith("/A") && ++reads === 2) return stale.promise;
    return { ...record(path.endsWith("/A") ? "A" : "B"), pinned: false, recent: true };
  } });
  try {
    await control.ready;
    ui.rows.find(row => row.dataset.replayId === "A").focus(); await flush();
    ui.action("pin");
    ui.rows.find(row => row.dataset.replayId === "B").focus(); await flush();
    ui.rows.find(row => row.dataset.replayId === "A").focus(); await flush();
    pinned = true;
    mutation.resolve({ ...record("A"), pinned: true, recent: true }); await flush();
    assert.match(ui.node(".replay-browser-preview").innerHTML, /aria-pressed="true"/);
    stale.resolve({ ...record("A"), pinned: false, recent: true }); await flush();
    assert.match(ui.node(".replay-browser-preview").innerHTML, /aria-pressed="true"/);
  } finally { control.dispose(); }
});

test("disposing during retention never reloads or repaints a previous account", async () => {
  const ui = dom(), mutation = pending();
  let loads = 0;
  const control = mountReplayBrowser(ui.host, { api: async (path, method = "GET") => {
    if (path === "/api/replays") { loads++; return { items: [item("A")] }; }
    return method === "PUT" ? mutation.promise : record();
  } });
  await control.ready;
  ui.rows[0].focus(); await flush();
  ui.action("pin");
  const before = ui.node(".replay-browser-preview").innerHTML;
  control.dispose();
  mutation.resolve({ ...record(), pinned: true, recent: true }); await flush();
  assert.equal(loads, 1);
  assert.equal(ui.host.children.length, 0);
  assert.equal(ui.node(".replay-browser-preview").innerHTML, before);
});

test("teaching replay exposes no manual retention and never mutates the replay directory", async () => {
  const ui = dom(), requests = [];
  const control = mountReplayBrowser(ui.host, {
    record: record(), api: async (...request) => { requests.push(request); },
    loadScene: async () => ({ mountDuelScene: () => ({ update() {}, dispose() {} }) }),
  });
  try {
    await control.ready;
    ui.action("pin"); await flush();
    assert.deepEqual(requests, []);
    assert.doesNotMatch(ui.root.innerHTML + ui.node(".replay-browser-preview").innerHTML, /replay-browser-retention|data-replay-action="pin"/);
  } finally { control.dispose(); }
});

test("replay chronology uses original game time even when an older replay is renamed", async () => {
  const ui = dom({ theme: "light" }), entries = [
    { ...item("A"), recorded_at: 1700000000.25, updated_at: 1800000000 },
    { ...item("B"), recorded_at: 1700000100.5, updated_at: 1700000100.5 },
  ];
  const control = mountReplayBrowser(ui.host, { api: async (path, method = "GET", body) => {
    if (path === "/api/replays") return { items: entries };
    if (method === "PUT") { entries[0].name = body.name; entries[0].updated_at = 1900000000; }
    return { ...record("A"), ...entries[0] };
  } });
  try {
    await control.ready;
    assert.deepEqual(ui.rows.map(row => row.dataset.replayId), ["B", "A"]);
    ui.rows.find(row => row.dataset.replayId === "A").focus(); await flush();
    ui.action("rename"); ui.node("[data-replay-name]").value = "较早的对局";
    ui.action("dialog-confirm"); await flush();
    assert.deepEqual(ui.rows.map(row => row.dataset.replayId), ["B", "A"]);
    assert.match(ui.node(".replay-browser-preview").innerHTML, /较早的对局/);
  } finally { control.dispose(); }
});

test("JSON export obtains fresh server data, preserves secrets locally and revokes download URLs", async () => {
  const ui = dom(),
    time = clock(),
    saved = { create: URL.createObjectURL, revoke: URL.revokeObjectURL },
    blobs = [],
    revoked = [],
    requests = [];
  let reads = 0;
  try {
    URL.createObjectURL = (blob) => {
      blobs.push(blob);
      return "blob:replay-test";
    };
    URL.revokeObjectURL = (url) => revoked.push(url);
    const fresh = {
      ...record("A", "我", false),
      name: "导出/回放",
      revision: 9,
    };
    const control = mountReplayBrowser(ui.host, {
      localAI: { sk: "local-private-secret" },
      api: async (path, method = "GET") => {
        requests.push({ path, method });
        if (path === "/api/replays") return { items: [item("A")] };
        reads++;
        return reads === 1 ? record() : fresh;
      },
    });
    await control.ready;
    ui.root.emit("click", ui.rows[0]);
    await flush();
    ui.action("export");
    await flush();
    assert.equal(reads, 2);
    assert.equal(blobs.length, 1);
    const data = await blobs[0].text();
    assert.deepEqual(JSON.parse(data), fresh);
    assert.doesNotMatch(data, /local-private-secret/);
    const anchor = ui.created.find((element) => element.name === "a");
    assert.equal(anchor.download, "导出_回放-A.json");
    assert.equal(anchor.clicked, true);
    assert.equal(
      requests.every((request) => request.method === "GET"),
      true,
    );
    control.dispose();
    assert.deepEqual(revoked, ["blob:replay-test"]);
    assert.equal(time.timers.size, 0);
  } finally {
    URL.createObjectURL = saved.create;
    URL.revokeObjectURL = saved.revoke;
    time.restore();
  }
});

test("export errors and account disposal never leave a download from a stale account", async () => {
  const saved = URL.createObjectURL;
  let downloads = 0;
  try {
    URL.createObjectURL = () => {
      downloads++;
      throw new Error("下载不可用");
    };
    const ui = dom(),
      result = pending();
    let reads = 0;
    const control = mountReplayBrowser(ui.host, {
      api: async (path) =>
        path === "/api/replays"
          ? { items: [item("A")] }
          : ++reads === 1
            ? record()
            : result.promise,
    });
    await control.ready;
    ui.root.emit("click", ui.rows[0]);
    await flush();
    ui.action("export");
    control.dispose();
    result.resolve(record());
    await flush();
    assert.equal(downloads, 0);
    const ui2 = dom(),
      errors = [];
    const control2 = mountReplayBrowser(ui2.host, {
      api: async (path) =>
        path === "/api/replays" ? { items: [item("A")] } : record(),
      onError: (error) => errors.push(error.message),
    });
    await control2.ready;
    ui2.root.emit("click", ui2.rows[0]);
    await flush();
    ui2.action("export");
    await flush();
    assert.deepEqual(errors, ["下载不可用"]);
    assert.match(ui2.node(".replay-browser-preview").innerHTML, /导出 JSON/);
    assert.doesNotMatch(
      ui2.node(".replay-browser-preview").innerHTML,
      /正在导出/,
    );
    control2.dispose();
  } finally {
    URL.createObjectURL = saved;
  }
});

test('replay card records remain attached to the clicked copy when catalog requests complete out of order',async()=>{
  const timers=clock(),ui=dom(),first=pending(),second=pending(),base={code:43711255,name:'禁止令',type:0x20002,desc:'原始卡文'};
  let sceneOptions,calls=0,control;
  try {
    control=mountReplayBrowser(ui.host,{record:record(),api:()=>++calls===1?first.promise:second.promise,
      loadScene:async()=>({mountDuelScene(_host,options){sceneOptions=options;return {update(){},dispose(){}};}})});
    await control.ready;
    const older=sceneOptions.onCard({...base,card_hints:[{type:2,value:89631139,text:'卡片记录：青眼白龙'}]});
    const newer=sceneOptions.onCard({...base,card_hints:[{type:2,value:46986414,text:'卡片记录：<黑魔术师>'}]});
    second.resolve(base);await newer;assert.match(ui.node('.replay-browser-card').innerHTML,/卡片记录：&lt;黑魔术师&gt;/);
    first.resolve(base);await older;assert.doesNotMatch(ui.node('.replay-browser-card').innerHTML,/青眼白龙/);
    assert.equal(base.card_hints,undefined);
  } finally {control?.dispose();timers.restore();}
});

test('replay zone cards preserve same-name instance records and discard stale frame clicks',async()=>{
  const timers=clock(),ui=dom(),value=record(),selected=[];let sceneOptions,control;
  const cards=[{code:43711255,location:16,sequence:0,card_hints:[{type:1,value:3,text:'数字记录：3'}]},
    {code:43711255,location:16,sequence:1,card_hints:[{type:1,value:7,text:'数字记录：7'}]}];
  value.frames[0].players[0].zones.grave=cards;
  try {
    control=mountReplayBrowser(ui.host,{record:value,api:async()=>{throw new Error('unexpected request');},onCard:(card,ref)=>selected.push({card,ref}),
      loadScene:async()=>({mountDuelScene(_host,options){sceneOptions=options;return {update(){},dispose(){}};}})});
    await control.ready;sceneOptions.onZone({player:0,zone:'grave',location:16});
    const panel=ui.node('.replay-browser-card'),buttons=cards.map((card,index)=>{
      const button=ui.doc.createElement('button');button.dataset.replayVisibleCard=String(card.code);button.dataset.replayVisibleIndex=String(index);panel.appendChild(button);return button;
    });
    for(const button of buttons)ui.root.emit('click',button);
    assert.deepEqual(selected.map(item=>item.card.card_hints[0].value),[3,7]);
    assert.equal(selected[1].ref.replay,true);
    control.seek(1);ui.root.emit('click',buttons[1]);assert.equal(selected.length,2);
  } finally {control?.dispose();timers.restore();}
});

test('replay visible thumbnails and full readings use versioned card settings while hidden cards remain unrequested',async()=>{
  const time=clock(),ui=dom(),source=record(),requests=[],revision='a'.repeat(64);let sceneOptions,control;
  source.frames[0].players[0].zones.grave=[{code:89631139,location:16,sequence:0},{code:0,location:16,sequence:1}];
  configureResourceCache({revision,assets:{}},{cardLanguage:'ja-JP',cardStyle:'RUSH_DUEL'});
  const urls=html=>[...html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map(match=>new URL(match[1].replaceAll('&amp;','&'),'https://game.invalid/'));
  try {
    control=mountReplayBrowser(ui.host,{record:source,api:async path=>{
      requests.push(path);return {code:89631139,name:'青眼白龙',type:0x11,desc:'完整卡文'};
    },loadScene:async()=>({mountDuelScene(_host,options){sceneOptions=options;return {update(){},dispose(){}};}})});
    await control.ready;sceneOptions.onZone({player:0,zone:'grave',location:16});
    const panel=ui.node('.replay-browser-card'),faces=urls(panel.innerHTML).filter(url=>url.pathname.startsWith('/card-image/'));
    assert.equal(faces.length,1);assert.equal(faces[0].pathname,'/card-image/89631139');
    assert.equal(faces[0].searchParams.get('width'),'352');assert.equal(faces[0].searchParams.get('rv'),revision);
    assert.equal(faces[0].searchParams.get('locale'),'ja-JP');assert.equal(faces[0].searchParams.get('style'),'RUSH_DUEL');
    assert.doesNotMatch(panel.innerHTML,/\/card-image\/0/);
    await sceneOptions.onCard({code:0},{});assert.deepEqual(requests,[]);
    await sceneOptions.onCard({code:89631139},{});
    const full=urls(panel.innerHTML).find(url=>url.pathname==='/card-image/89631139');
    assert.ok(full);assert.ok(!full.searchParams.has('width'));assert.equal(full.searchParams.get('rv'),revision);
    assert.equal(full.searchParams.get('locale'),'ja-JP');assert.equal(full.searchParams.get('style'),'RUSH_DUEL');
    assert.deepEqual(requests,['/api/cards/89631139']);
  }finally{control?.dispose();time.restore();configureResourceCache(null,{cardLanguage:null,cardStyle:null});}
});
