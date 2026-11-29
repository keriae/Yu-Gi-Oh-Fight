// Measure the shipping style cascade so fixed-height button text cannot inherit
// a tall baseline or asymmetric padding from another page or density.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {dumpChromiumDOM} from "./helpers/chromium-layout.mjs";
const directory=fileURLToPath(new URL("../../../clients/web/",import.meta.url));
test("settings and shared menu action plates center text at every desktop density in both themes",{timeout:30000},async t=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),"ygo-button-centers-"));
  try{
    const index=fs.readFileSync(path.join(directory,"index.html"),"utf8");
    const css=[...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match=>fs.readFileSync(path.join(directory,match[1]),"utf8").replaceAll("/assets/",pathToFileURL(path.join(directory,"assets")).href+"/")).join("\n");
    const results=await Promise.all([[1280,720,"compact"],[1920,1080,"normal"],[2560,1600,"large"]].map(async([width,height,density])=>{
      const fixture=path.join(temporary,`buttons-${density}.html`);
      fs.writeFileSync(fixture,`<!doctype html><html><head><meta charset="utf-8"><style>${css}
*,*::before,*::after{transition:none!important;animation:none!important}
#other-actions{position:absolute;left:24px;top:100px;z-index:10;width:600px}
#other-actions>div{position:relative;margin:12px 0;max-width:600px}
</style></head><body><div class="client-stage" id="client-stage" data-density="${density}" data-page="settings"><main id="page"></main><div id="other-actions"><div class="library-tabs"><button class="active">全部卡组</button><button>我的卡组</button></div><div class="cn-tabs"><button class="selected">卡牌收藏</button><button>外观</button></div><div class="editor-tabs"><button class="active">怪兽</button><button>魔法</button><button>陷阱</button></div><div class="button-row"><button>复制卡组</button><button class="primary">开始决斗</button></div></div></div><pre id="button-centers-result"></pre><script type="module">
import{createSettingsDraft,renderNativeSettings}from ${JSON.stringify(pathToFileURL(path.join(directory,"settings-native.js")).href)};
import{createAIQuotaViewState,renderAIQuotaView}from ${JSON.stringify(pathToFileURL(path.join(directory,"ai-quota-view.js")).href)};
const quotaState=createAIQuotaViewState();quotaState.quota={is_admin:true,daily_limit_tokens:50000000,daily_used_tokens:10,daily_remaining_tokens:49999990,balance_tokens:0};quotaState.adminExpanded=true;quotaState.createdCode={code:'YGO-SAMPLE',tokens:50000000};quotaState.codes=[{id:'1',hint:'YGO-****-SAMPLE',tokens:50000000,status:'active'}];
const stage=document.querySelector('#client-stage'),page=document.querySelector('#page'),results=[];
stage.style.setProperty('--cw','${width}px');stage.style.setProperty('--ch','${height}px');stage.style.setProperty('--stage-scale','1');
const box=node=>{const r=node.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height};};
try{for(const theme of['light','classic']){document.documentElement.dataset.theme=theme;
for(const category of['general','graphics','duel','ai']){const state=createSettingsDraft({theme});state.category=category;state.aiExpanded=true;page.innerHTML=renderNativeSettings(state,{renderQuota:()=>renderAIQuotaView(quotaState)});
for(const button of document.querySelectorAll('.native-settings button:not([data-native-category]),#other-actions button')){
  const walker=document.createTreeWalker(button,NodeFilter.SHOW_TEXT),range=document.createRange();let first,last;
  while(walker.nextNode())if(walker.currentNode.textContent.trim()){first||=walker.currentNode;last=walker.currentNode;}
  if(!first)continue;range.setStart(first,0);range.setEnd(last,last.textContent.length);
  const text=range.getBoundingClientRect(),r=box(button),style=getComputedStyle(button);
  results.push({theme,category,density:'${density}',text:button.textContent.trim(),button:r,bounds:{x:text.x,y:text.y,width:text.width,height:text.height},display:style.display,align:style.alignItems,justify:style.justifyContent});
}}}}catch(error){results.push({error:String(error?.message||error)});}
document.querySelector('#button-centers-result').textContent=JSON.stringify(results);
</script></body></html>`);
      const output=await dumpChromiumDOM(fixture,{resultId:"button-centers-result",windowSize:`${width},${height}`,timeout:20000,signal:t.signal});
      return JSON.parse(output.match(/<pre id="button-centers-result">(.*?)<\/pre>/s)[1]);
    }));
    for(const item of results.flat()){
      assert.equal(item.error,undefined,item.error);const label=`${item.theme} ${item.density} ${item.category} ${item.text}`;
      assert.ok(["flex","inline-flex"].includes(item.display),label+": fixed action plate uses a centered content box");
      assert.equal(item.align,"center",label+": centers vertically");assert.equal(item.justify,"center",label+": centers horizontally");
      const r=item.button,b=item.bounds;
      assert.ok(Math.abs(b.x+b.width/2-r.x-r.width/2)<2,label+": text centered horizontally");
      assert.ok(Math.abs(b.y+b.height/2-r.y-r.height/2)<2,label+": text centered vertically");
      assert.ok(b.width<=r.width+1&&b.height<=r.height+1,label+": label fits within its button");
    }
  }finally{fs.rmSync(temporary,{recursive:true,force:true});}
});
