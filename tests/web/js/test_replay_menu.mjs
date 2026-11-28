/** Production DOM, CSS hit testing and bubbling routes; no running game server. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {dumpChromiumDOM} from "./helpers/chromium-layout.mjs";

const directory = fileURLToPath(new URL("../../../clients/web/", import.meta.url));

test("light replay retention is reachable and the menu never intercepts Play or confirmed actions", {timeout: 30000}, async t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "ygo-replay-menu-"));
  try {
    const index = fs.readFileSync(path.join(directory, "index.html"), "utf8"),
      sheets = [...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match => match[1]),
      css = sheets.map(name => fs.readFileSync(path.join(directory, name), "utf8").replaceAll("/assets/", pathToFileURL(path.join(directory, "assets")).href + "/")).join("\n"),
      moduleURL = pathToFileURL(path.join(directory, "replay-browser.js")).href,
      fixture = path.join(temporary, "replay-menu.html");
    fs.writeFileSync(fixture, `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><style>${css}
body{margin:0!important}.client-stage{position:relative!important;inset:auto!important;transform:none!important}
.replay-browser,.replay-browser *{transition:none!important;animation:none!important}
#replay-host{width:100%;height:100%}
</style></head><body><div class="client-stage"><div id="replay-host"></div></div><pre id="replay-menu-result"></pre><script type="module">
import {mountReplayBrowser} from ${JSON.stringify(moduleURL)};
const stage=document.querySelector('.client-stage'),host=document.querySelector('#replay-host'),results=[];
const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
const hit=button=>{const r=button.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);};
for(const [width,height] of [[1280,720],[1900,1080],[2560,1600]]){
  stage.style.width=width+'px';stage.style.height=height+'px';
  stage.style.setProperty('--cw',width+'px');stage.style.setProperty('--ch',height+'px');
  const requests=[];let mounts=0,pinned=false;
  const players=[{id:'self',name:'测试玩家',lp:8000,zones:{}},{id:'other',name:'AI 分身',lp:0,zones:{}}];
  const recording={id:'A',mode:'ai',status:'finished',end_reason:'native',winner:'self',players,recent:true,recorded_at:1700000000,
    frames:[{revision:1,turn:1,players,board:{viewer_side:0}},{revision:2,turn:2,players,board:{viewer_side:0}}]};
  const control=mountReplayBrowser(host,{userId:'self',api:async(path,method='GET',body)=>{
    requests.push({path,method,body});if(method==='PUT')pinned=body.pinned;
    return path==='/api/replays'?{items:[{...recording,pinned,frame_count:2}],retention:{recent_limit:10,pinned_limit:10,pinned_count:Number(pinned)}}:{...recording,pinned};
  },loadScene:async()=>({mountDuelScene(){mounts++;return{update(){},dispose(){}};}})});
  try{
    await control.ready;
    const root=host.querySelector('.replay-browser');
    root.querySelector('[data-replay-id="A"]').click();await flush();
    const preview=root.querySelector('.replay-browser-preview');
    const menu=()=>preview.querySelector('.replay-browser-more-actions');
    const play=()=>preview.querySelector('[data-replay-action="play"]');
    const dialog=root.querySelector('.replay-browser-dialog-layer');
    const result={width,height,closedDisplay:getComputedStyle(menu().querySelector('.replay-browser-more-list')).display,
      closedPlayHit:hit(play())?.closest('[data-replay-action]')?.dataset.replayAction};
    const reader=preview.querySelector('.replay-browser-reader'),pin=preview.querySelector('[data-replay-action="pin"]');
    result.pinInReader=reader.contains(pin);
    pin.scrollIntoView({block:'center'});
    result.pinHit=hit(pin)?.closest('[data-replay-action]')?.dataset.replayAction;
    const pinBounds=pin.getBoundingClientRect(),readerBounds=reader.getBoundingClientRect();
    result.pinWithinReader=pinBounds.top>=readerBounds.top&&pinBounds.bottom<=readerBounds.bottom;
    pin.innerHTML='<span>保留此回放</span>';
    pin.querySelector('span').dispatchEvent(new MouseEvent('click',{bubbles:true}));await flush();
    result.pinSaved=preview.querySelector('[data-replay-action="pin"]').getAttribute('aria-pressed')==='true';
    result.pinCount=root.querySelector('.replay-browser-retention-summary').textContent;
    result.pinRequests=requests.filter(request=>request.method==='PUT');
    menu().querySelector('summary').click();
    result.open=menu().open;
    result.labels=[...menu().querySelectorAll('button')].map(button=>button.textContent.trim());
    result.openPlayHit=hit(play())?.closest('[data-replay-action]')?.dataset.replayAction;
    result.menuBottom=menu().querySelector('.replay-browser-more-list').getBoundingClientRect().bottom;
    result.playTop=play().getBoundingClientRect().top;
    hit(play()).dispatchEvent(new MouseEvent('click',{bubbles:true}));await flush();
    result.playOpened=!root.querySelector('.replay-browser-player').hidden;
    result.playDialogHidden=dialog.hidden;result.playMenuClosed=!menu().open;
    root.querySelector('[data-replay-action="close"]').click();await flush();
    menu().querySelector('summary').click();
    const deletion=menu().querySelector('[data-replay-action="delete"]');
    deletion.innerHTML='<span>删除…</span>';
    result.deleteHit=hit(deletion)?.closest('[data-replay-action]')?.dataset.replayAction;
    deletion.querySelector('span').dispatchEvent(new MouseEvent('click',{bubbles:true}));
    result.deleteConfirmed=!dialog.hidden&&dialog.querySelector('h2').textContent==='删除回放';
    result.deleteMenuClosed=!menu().open;
    dialog.querySelector('[data-replay-action="dialog-cancel"]').click();await flush();
    result.cancelDialogHidden=dialog.hidden;
    result.afterCancelPlayHit=hit(play())?.closest('[data-replay-action]')?.dataset.replayAction;
    hit(play()).dispatchEvent(new MouseEvent('click',{bubbles:true}));await flush();
    result.afterCancelPlayOpened=!root.querySelector('.replay-browser-player').hidden&&dialog.hidden;
    result.mounts=mounts;result.deleteRequests=requests.filter(request=>request.method==='DELETE').length;
    results.push(result);
  }finally{control.dispose();}
}
document.querySelector('#replay-menu-result').textContent=JSON.stringify(results);
</script></body></html>`);
    const output = await dumpChromiumDOM(fixture, {resultId: "replay-menu-result", windowSize: "2700,1700", signal: t.signal}),
      results = JSON.parse(output.match(/<pre id="replay-menu-result">(.*?)<\/pre>/s)[1]);
    assert.equal(results.length, 3);
    for (const result of results) {
      const context = `${result.width}×${result.height}`;
      assert.equal(result.closedDisplay, "none", context);
      assert.equal(result.open, true, context);
      assert.equal(result.pinInReader, true, context + ": retention stays in the scrollable preview");
      assert.equal(result.pinHit, "pin", context + ": retention is clickable");
      assert.equal(result.pinWithinReader, true, context + ": retention does not overlap fixed actions");
      assert.equal(result.pinSaved, true, context + ": nested retention click saves server state");
      assert.match(result.pinCount, /手动保留 1 \/ 10 场/, context);
      assert.deepEqual(result.pinRequests, [{path: "/api/replays/A", method: "PUT", body: {pinned: true}}], context);
      for (const key of ["closedPlayHit", "openPlayHit", "afterCancelPlayHit"]) assert.equal(result[key], "play", context + ": " + key);
      assert.ok(result.menuBottom < result.playTop, context + ": menu stays above the primary action");
      assert.equal(result.labels.length, 5, context);assert.ok(result.labels.every(Boolean), context + ": all menu actions retain text");
      assert.equal(result.deleteHit, "delete", context);
      for (const key of ["playOpened", "playDialogHidden", "playMenuClosed", "deleteConfirmed", "deleteMenuClosed", "cancelDialogHidden", "afterCancelPlayOpened"]) assert.equal(result[key], true, context + ": " + key);
      assert.equal(result.mounts, 2, context + ": both primary clicks load playback");
      assert.equal(result.deleteRequests, 0, context + ": cancellation sends no deletion");
    }
  } finally {fs.rmSync(temporary, {recursive: true, force: true});}
});
