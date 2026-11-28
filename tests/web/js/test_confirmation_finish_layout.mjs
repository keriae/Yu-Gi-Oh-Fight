import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {harness,humanDuel,nativeCard} from './helpers/client-harness.mjs';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';

test('native card confirmation keeps Finish reachable through layout and field view',{timeout:30000},async t=>{
  const directory=fileURLToPath(new URL('../../../clients/web/',import.meta.url)),temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-confirmation-layout-'));
  try {
    const index=fs.readFileSync(path.join(directory,'index.html'),'utf8'),
      sheets=[...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match=>match[1]),
      css=sheets.map(name=>fs.readFileSync(path.join(directory,name),'utf8').replaceAll('/assets/',pathToFileURL(path.join(directory,'assets')).href+'/')).join('\n'),
      source=fs.readFileSync(path.join(directory,'duel-ui.js'),'utf8').replaceAll('export function ','function '),cases=[];
    for(const count of [5,15]) {
      const h=harness();humanDuel(h,{id:'next-prompt',kind:13,title:'是否发动效果？',actions:[{id:'yes',kind:'yes',label:'是'}]});
      h.S.duelConfirmEvent={id:12,type:'confirm',count,cards:Array.from({length:count},(_,sequence)=>({card:{...nativeCard(0,1,sequence),name:sequence===0?'被封印的艾克佐迪亚':`确认卡片 ${sequence+1}`}}))};
      const prompt=h.context.duelConfirmPrompt(),markup=h.actionPanel();
      assert.match(markup,/data-finish-confirmation>结束</);assert.doesNotMatch(markup,/data-submit-actions|data-cancel-actions|disabled/);
      cases.push({count,prompt,markup});
    }
    const fixture=path.join(temporary,'confirmation.html');
    fs.writeFileSync(fixture,`<!doctype html><html data-theme="light"><head><style>${css}\n#action-panel,#action-panel *{animation:none!important;transition:none!important}</style></head><body>
<div class="client-stage in-duel" style="position:relative!important;inset:auto!important;transform:none!important"><div class="native-duel"><div id="duel-scene"></div><aside id="action-panel" class="panel native-action-panel"></aside></div></div><pre id="confirmation-result"></pre>
<script>window.addEventListener('load',()=>{
${source}
const stage=document.querySelector('.client-stage'),host=document.querySelector('#duel-scene'),panel=document.querySelector('#action-panel'),results=[];
panel.animate=undefined;
const rect=element=>{const value=element.getBoundingClientRect();return {left:value.left,top:value.top,right:value.right,bottom:value.bottom,width:value.width,height:value.height};};
const inspect=element=>{const bounds=rect(element),hit=document.elementFromPoint(bounds.left+bounds.width/2,bounds.top+bounds.height/2);let clicked=false;element.addEventListener('click',()=>clicked=true,{once:true});hit?.click();return {bounds,reachable:element===hit||element.contains(hit),clicked,disabled:!!element.disabled,pointerEvents:getComputedStyle(element).pointerEvents,hit:hit?.tagName};};
for(const scene of ['classic','light-court','ancient-egypt','battle-academy','duel-city','skyscraper'])for(const [width,height] of [[1528,904],[1280,800],[640,360],[568,320]])for(const entry of ${JSON.stringify(cases)}) {
  document.documentElement.dataset.theme=scene==='classic'?'classic':'light';stage.style.width=width+'px';stage.style.height=height+'px';stage.style.setProperty('--cw',width+'px');stage.style.setProperty('--ch',height+'px');host.style.width=width+'px';host.style.height=height+'px';
  panel.hidden=false;panel.dataset.mode='selection';panel.innerHTML=entry.markup;
  layoutDuelPopup(panel,host,{prompt:entry.prompt,mode:'selection',scene,player:0});
  const finish=panel.querySelector('[data-finish-confirmation]'),title=panel.querySelector('h3'),list=panel.querySelector('.prompt-actions'),footer=panel.querySelector('.button-row.native-effect-confirm'),card=panel.querySelector('[data-confirm-card]'),field=panel.querySelector('[data-view-field]');
  const selection={finish:inspect(finish),card:inspect(card.querySelector('.native-picker-face')),field:inspect(field),title:rect(title),list:rect(list),footer:rect(footer),panel:rect(panel),root:rect(stage),hook:finish.hasAttribute('data-finish-confirmation'),cardCount:panel.querySelectorAll('[data-confirm-card]').length,engineResponses:panel.querySelectorAll('[data-action-id], [data-submit-actions], [data-cancel-actions]').length};
  panel.dataset.mode='field';panel.innerHTML='<button data-return-selection aria-label="返回选择">⌃</button>';
  layoutDuelPopup(panel,host,{prompt:entry.prompt,mode:'field',scene,player:0});
  const returning=inspect(panel.querySelector('[data-return-selection]'));
  panel.dataset.mode='selection';panel.innerHTML=entry.markup;
  layoutDuelPopup(panel,host,{prompt:entry.prompt,mode:'selection',scene,player:0});
  results.push({scene,width,height,count:entry.count,...selection,returning,restoredFinish:inspect(panel.querySelector('[data-finish-confirmation]'))});
}
document.querySelector('#confirmation-result').textContent=JSON.stringify(results);
},{once:true});</script></body></html>`);
    const output=await dumpChromiumDOM(fixture,{resultId:'confirmation-result',windowSize:'1700,1100',signal:t.signal}),results=JSON.parse(output.match(/<pre id="confirmation-result">(.*?)<\/pre>/s)[1]);
    assert.equal(results.length,48);
    for(const result of results) {
      const context=JSON.stringify({scene:result.scene,width:result.width,height:result.height,count:result.count});
      assert.equal(result.hook,true,context+': the live Finish response hook remains intact');
      assert.equal(result.cardCount,result.count,context);assert.equal(result.engineResponses,0,context+': acknowledgement stays separate from the next engine prompt');
      for(const name of ['finish','card','field','returning','restoredFinish']) {
        assert.equal(result[name].disabled,false,context+' '+name);assert.equal(result[name].reachable,true,context+' '+name+' '+JSON.stringify(result[name]));assert.equal(result[name].clicked,true,context+' '+name);
      }
      assert.ok(result.title.bottom<=result.list.top+.02&&result.list.bottom<=result.footer.top+.02,context+': Finish stays below the displayed cards');
      const button=result.finish.bounds;
      assert.ok(button.top>=result.footer.top-.02&&button.bottom<=result.panel.bottom+.02&&button.left>=result.panel.left-.02&&button.right<=result.panel.right+.02,context+': Finish stays inside the native footer');
      assert.ok(button.left>=result.root.left-.02&&button.right<=result.root.right+.02&&button.top>=result.root.top-.02&&button.bottom<=result.root.bottom+.02,context+': Finish remains inside the viewport');
    }
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});
