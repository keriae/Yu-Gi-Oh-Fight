/** Real stylesheet/DOM geometry for AI status beside the native scaled HUD. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';

const client=fileURLToPath(new URL('../../../clients/web/',import.meta.url));

test('AI status avoids scaled LP, tutorial and playback controls while long decisions scroll',{timeout:30000},async t=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-ai-panel-layout-'));
  try {
    const index=fs.readFileSync(path.join(client,'index.html'),'utf8'),
      sheets=[...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match=>match[1]),
      css=sheets.map(name=>fs.readFileSync(path.join(client,name),'utf8').replaceAll('/assets/',pathToFileURL(path.join(client,'assets')).href+'/')).join('\n'),
      popup=fs.readFileSync(path.join(client,'duel-ui.js'),'utf8').replaceAll('export function ','function '),
      controls=fs.readFileSync(path.join(client,'duel-controls.js'),'utf8').replace(/^import .*;\s*$/m,'').replaceAll('export function ','function '),
      fixture=path.join(temporary,'ai-status.html');
    fs.writeFileSync(fixture,`<!doctype html><html data-theme="light"><head><meta charset="utf-8"><style>${css}</style></head><body>
<div class="client-stage in-duel" id="client-stage" data-page="duel"><main id="page"><div class="native-duel">
<div id="duel-scene" class="native-duel-scene"></div><div class="native-duel-hud">
<div class="native-lp near"><div class="avatar portrait"></div><div><strong>决斗搭档</strong><span><small>LP</small><b>8000</b></span></div></div>
<div class="native-lp far"><div class="avatar portrait"></div><div><strong>决斗搭档</strong><span><small>LP</small><b>8000</b></span></div></div></div>
<div id="controls"></div><aside class="native-duel-guide" hidden><header><strong>分步指导</strong></header></aside>
<aside id="action-panel" data-mode="ai"><h3>AI 决策</h3><div class="ai-status"><p></p></div><div class="button-row native-ai-controls"><button data-ai-pause>暂停 AI · 手动操作</button></div></aside>
</div></main></div><pre id="ai-layout-result"></pre>
<script>window.onerror=message=>{document.querySelector('#ai-layout-result').textContent=JSON.stringify([{error:String(message)}]);};</script>
<script>window.addEventListener('load',()=>{
${popup}\n${controls}
const stage=document.querySelector('#client-stage'),duel=document.querySelector('.native-duel'),host=document.querySelector('#duel-scene'),panel=document.querySelector('#action-panel'),guide=document.querySelector('.native-duel-guide'),results=[];
document.querySelector('#controls').innerHTML=renderNativeDuelControls();
const rect=node=>{const r=node.getBoundingClientRect(),s=stage.getBoundingClientRect();return {left:r.left-s.left,top:r.top-s.top,right:r.right-s.left,bottom:r.bottom-s.top,width:r.width,height:r.height};};
for(const theme of ['classic','light'])for(const [width,height,scale,dpr] of [[1280,720,1,1],[1920,1080,1,1],[2560,1440,1,1],[3840,2160,1,1],[1920,1200,.5,2],[720,1280,1,1]])for(const tutorial of [false,true])for(const long of [false,true]) {
  document.documentElement.dataset.theme=theme;Object.defineProperty(window,'devicePixelRatio',{value:dpr,configurable:true});
  stage.style.setProperty('--cw',width+'px');stage.style.setProperty('--ch',height+'px');stage.style.setProperty('--stage-scale',String(scale));
  stage.dataset.density=width<1600?'compact':width>=2400?'large':'normal';
  guide.hidden=!tutorial;panel.querySelector('.ai-status p').textContent=long?Array(160).fill('发动效果：选择卡组中的卡片加入手牌，确认双方场面后执行下一项决策。').join(String.fromCharCode(10)):'发动效果：码丽丝<兵卒>睡鼠';
  const binding=bindNativeDuelControls(duel);
  layoutDuelPopup(panel,host,{mode:'ai',scene:theme==='light'?'light-court':'classic'});
  const status=panel.querySelector('.ai-status'),button=panel.querySelector('[data-ai-pause]'),header=panel.querySelector('h3'),far=duel.querySelector('.native-lp.far'),
    obstacles=[...duel.querySelectorAll('.native-lp,.native-duel-controls,.native-duel-speed,.native-duel-guide')].filter(node=>!node.hidden).map(rect);
  results.push({theme,width,height,scale,dpr,tutorial,long,stage:rect(stage),panel:rect(panel),button:rect(button),header:rect(header),far:rect(far),obstacles,status:{scrollHeight:status.scrollHeight,clientHeight:status.clientHeight,overflow:getComputedStyle(status).overflowY}});
  binding.dispose();
}
document.querySelector('#ai-layout-result').textContent=JSON.stringify(results);
},{once:true});</script></body></html>`);
    const output=await dumpChromiumDOM(fixture,{resultId:'ai-layout-result',windowSize:'3840,2160',signal:t.signal}),
      results=JSON.parse(output.match(/<pre id="ai-layout-result">(.*?)<\/pre>/s)[1]),
      separate=(a,b)=>a.right<=b.left+.1 || b.right<=a.left+.1 || a.bottom<=b.top+.1 || b.bottom<=a.top+.1,
      inside=(a,b)=>a.left>=b.left-.1 && a.right<=b.right+.1 && a.top>=b.top-.1 && a.bottom<=b.bottom+.1;
    assert.equal(results[0].error,undefined,results[0].error);assert.equal(results.length,48);
    for(const result of results) {
      const label=JSON.stringify({theme:result.theme,width:result.width,height:result.height,scale:result.scale,tutorial:result.tutorial,long:result.long}),
        viewport={left:0,top:0,right:result.stage.width,bottom:result.stage.height};
      assert.ok(inside(result.panel,viewport),label+': status remains inside the battlefield');
      for(const obstacle of result.obstacles)assert.ok(separate(result.panel,obstacle),label+': status does not cover a native HUD element');
      assert.ok(inside(result.button,result.panel),label+': manual control remains visible');
      assert.ok(inside(result.header,result.panel),label+': status heading remains visible');
      if(!result.tutorial)assert.ok(result.panel.top>result.far.bottom,label+': top-right status follows the transformed LP plate');
      if(result.long){assert.equal(result.status.overflow,'auto');assert.ok(result.status.scrollHeight>result.status.clientHeight,label+': lengthy decisions scroll inside the status');}
    }
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});
