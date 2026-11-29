import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {harness,humanDuel,nativeCard} from './helpers/client-harness.mjs';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';

async function materialCandidateMarkup(h,expectedField) {
  const choices=Array.from(h.S.choices),prompt=h.S.duel.prompt;
  h.applyState({...h.S.duel,revision:h.S.duel.revision+1,prompt:{...prompt,id:prompt.id+'-incoming'}},{resourcesReady:true});
  assert.equal(h.S.fieldView,expectedField,'incoming candidates use the native field or popup default');
  h.S.choices=choices;
  if(expectedField) {
    const field=h.actionPanel();
    assert.match(field,/data-view-candidates/,'native field choices offer an explicit candidate view');
    assert.doesNotMatch(field,/data-action-id=/,'the initial field view does not render candidate card buttons');
    h.bindDuelActions();
    await h.node('[data-view-candidates]').click();
    assert.equal(h.S.fieldView,false,'open the candidate alternate before measuring card layout');
    assert.deepEqual(Array.from(h.S.choices),choices,'opening candidates preserves the pending material selection');
    assert.equal(h.S.actionSubmitting,false,'opening candidates is a local view change');
  }
  return h.actionPanel();
}

test('material candidate views keep confirmation below the cards in real browser layouts',{timeout:30000},async t=>{
  const directory=fileURLToPath(new URL('../../../clients/web/',import.meta.url)),temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-material-layout-'));
  try {
    const index=fs.readFileSync(path.join(directory,'index.html'),'utf8'),
      sheets=[...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match=>match[1]),
      css=sheets.map(name=>fs.readFileSync(path.join(directory,name),'utf8').replaceAll('/assets/',pathToFileURL(path.join(directory,'assets')).href+'/')).join('\n'),
      source=fs.readFileSync(path.join(directory,'duel-ui.js'),'utf8').replaceAll('export function ','function '),
      frameLoop=fs.readFileSync(path.join(directory,'client-frame-loop.js'),'utf8').replaceAll('export function ','function '),
      clock=fs.readFileSync(path.join(directory,'duel-clock.js'),'utf8').replace(/^import .*;\s*$/m,'').replaceAll('export function ','function '),cases=[];
    for(const pausedAI of [false,true])for(const field of [true,false])for(const kind of [15,20,22,23,26])for(const confirmLeft of [false,true]) {
      const h=harness(),card=nativeCard(0,field?4:2,0),
        actions=kind===26?[{id:'next',label:'下一张素材',selected:false,card},{id:'prior',label:'撤回素材',selected:true,card:{...card,sequence:1}}]
          :[{id:'one',label:'素材一',release_value:1,capacity:1,values:[1,0],card},{id:'two',label:'素材二',release_value:2,capacity:2,values:[2,0],card:{...card,sequence:1}}],
        prompt={id:`${kind}-${field}`,kind,title:kind===20?'请选择解放的怪兽':'请选择要作为融合素材的卡',min:1,max:kind===26?1:2,tribute_min:2,target:2,exact:true,allow_duplicates:kind===22,cancelable:true,finishable:false,actions};
      humanDuel(h,prompt);h.S.preferences.client_settings={Confirm:confirmLeft};h.S.choices=kind===26?['next']:kind===22?['two','two']:['two'];
      if(pausedAI){h.S.duel.players[0].ai=true;h.S.duel.ai_routes={A:'server'};h.S.aiPaused=true;h.S.aiNote='自动操作已暂停，手动选择素材后可继续 AI。';}
      cases.push({pausedAI,field,kind,confirmLeft,prompt,markup:await materialCandidateMarkup(h,field)});
    }
    {
      const h=harness(),actions=[
        {id:'public',label:'真正之光',card:{code:62089826,name:'真正之光',player:1,location:8,sequence:0,position:1,type:4}},
        ...[1,2].map(sequence=>({id:`hidden-${sequence}`,label:'选择未知卡片',card:{code:0,name:'未知卡片',player:1,location:8,sequence,position:8,image:'/card-back.svg'}})),
      ],prompt={id:'mixed-field-banish',kind:15,title:'请选择要除外的卡',min:1,max:1,cancelable:true,actions};
      humanDuel(h,prompt);h.S.preferences.client_settings={Confirm:false};h.S.choices=['hidden-1'];
      const markup=await materialCandidateMarkup(h,true);
      assert.match(markup,/card-image\/62089826/,'the public card keeps its disclosed card face');
      for(const id of ['hidden-1','hidden-2']) {
        const cardMarkup=markup.match(new RegExp(`<button data-action-id="${id}"[^>]*>([\\s\\S]*?)<\\/button>`))?.[1];
        assert.ok(cardMarkup,`the hidden physical card ${id} retains its own action ID`);
        const image=cardMarkup.match(/<img[^>]+src="([^"]+)"/);
        assert.ok(image,`the unknown ${id} candidate must have a card back, not a text-only row`);
        assert.match(image[1],/^\/(?:card-back\.svg|assets\/mac-appearance\/sleeve\/[^/]+\.png)(?:\?.*)?$/,'unknown candidates use a public card-back resource');
        assert.doesNotMatch(cardMarkup,/\/(?:card-image|card-art)\//,'an unknown candidate must not borrow a disclosed card face');
      }
      cases.push({pausedAI:false,field:true,kind:15,confirmLeft:false,mixedHidden:true,prompt,markup});
    }
    for(const field of [true,false])for(const confirmLeft of [false,true])for(const scenario of ['mandatory-synchro','finish-only','zero-optional']) {
      const h=harness(),card=nativeCard(0,field?4:2,0),hint='1只调整＋1只以上调整以外的怪兽',
        prompt=scenario==='mandatory-synchro'
          ?{id:`${scenario}-${field}`,kind:23,title:hint,min:1,max:1,target:8,exact:true,cancelable:true,
            mandatory:[{...card,name:'固定调整素材',type:0x1011,level:2,values:[2,0]}],actions:[
              {id:'optional',label:'调整以外的素材',values:[6,0],card:{...card,sequence:1,name:'调整以外的素材',type:0x11,level:6}},
              {id:'cancel',kind:'cancel',label:'取消'}]}
          :scenario==='finish-only'
            ?{id:`${scenario}-${field}`,kind:26,title:'请选择融合素材',min:1,max:1,overall_min:2,overall_max:128,finishable:true,can_cancel:false,cancelable:true,actions:[
              {id:'prior-one',label:'撤回素材一',selected:true,card},
              {id:'prior-two',label:'撤回素材二',selected:true,card:{...card,sequence:1}},
              {id:'next',label:'下一张素材',selected:false,card:{...card,sequence:2}},
              {id:'finish',kind:'cancel',label:'完成选择'}]}
            :{id:`${scenario}-${field}`,kind:15,title:'请选择最多2张卡片',min:0,max:2,cancelable:true,actions:[
              {id:'one',label:'卡片一',card},{id:'two',label:'卡片二',card:{...card,sequence:1}},
              {id:'cancel',kind:'cancel',label:'取消'}]};
      humanDuel(h,prompt);h.S.preferences.client_settings={Confirm:confirmLeft};h.S.choices=scenario==='mandatory-synchro'?['optional']:[];
      const markup=await materialCandidateMarkup(h,field);
      if(scenario==='mandatory-synchro') {
        const fixed=markup.match(/<button\b[^>]*data-mandatory-material[^>]*>[\s\S]*?<\/button>/)?.[0];
        assert.ok(fixed);assert.doesNotMatch(fixed,/data-action-id/,'fixed materials stay outside the response IDs');
        assert.deepEqual(Array.from(h.S.choices),['optional']);assert.ok(markup.includes(hint),'the native composition hint is preserved');
      }
      let submitted;h.override('submitActions',ids=>{submitted=Array.from(ids);});await h.confirmDuelActions();
      assert.deepEqual(submitted,scenario==='mandatory-synchro'?['optional']:scenario==='finish-only'?['finish']:[],`${scenario} confirms only its native response IDs`);
      cases.push({pausedAI:false,field,kind:prompt.kind,confirmLeft,scenario,prompt,markup});
    }
    const fixture=path.join(temporary,'materials.html');
    fs.writeFileSync(fixture,`<!doctype html><html data-theme="light"><head><style>${css}\n#action-panel,#action-panel *{animation:none!important;transition:none!important}</style></head><body>
<div class="client-stage in-duel" style="position:relative!important;inset:auto!important;transform:none!important"><div class="native-duel"><div id="duel-scene"></div><div class="native-turn">第1回合 · 主要阶段1</div><div id="native-duel-clock" hidden></div><div id="native-prompt-hint" class="native-prompt-hint"></div><aside id="action-panel" class="panel native-action-panel"></aside></div></div><pre id="material-result"></pre>
<script>window.addEventListener('load',()=>{
${source}\n${frameLoop}\n(function(){${clock}\nwindow.mountDuelClock=mountDuelClock;})();
const stage=document.querySelector('.client-stage'),host=document.querySelector('#duel-scene'),panel=document.querySelector('#action-panel'),results=[];
// Measure settled geometry; entry motion is covered by the popup animation tests.
panel.animate=undefined;
const rect=element=>{const value=element.getBoundingClientRect();return {left:value.left,top:value.top,right:value.right,bottom:value.bottom,width:value.width,height:value.height};};
for(const theme of ['classic','light'])for(const [width,height] of [[1280,800],[640,360],[568,320]])for(const entry of ${JSON.stringify(cases)}) {
  document.documentElement.dataset.theme=theme;stage.style.width=width+'px';stage.style.height=height+'px';stage.style.setProperty('--cw',width+'px');stage.style.setProperty('--ch',height+'px');host.style.width=width+'px';host.style.height=height+'px';
  const clock=mountDuelClock(document.querySelector('#native-duel-clock'),{state:{id:entry.prompt.id,status:'playing',prompt:{player:'A'},players:[{id:'A',name:'玩家A'},{id:'B',name:'玩家B'}],clock:{enabled:true,enforced:false,version:1,sampled_at:1,limit_seconds:180,remaining_ms:{A:entry.kind===26?0:180000,B:180000},active_player:'A'}},selfId:'A',single:true,compact:true,now:()=>0,requestAnimationFrame:()=>1,cancelAnimationFrame:()=>{}});
  const hint=document.querySelector('#native-prompt-hint');hint.textContent=entry.prompt.title;hint.hidden=theme==='light'||entry.pausedAI;
  panel.hidden=false;panel.dataset.mode='selection';panel.innerHTML=entry.markup;
  layoutDuelPopup(panel,host,{prompt:entry.prompt,mode:panel.dataset.mode,scene:theme==='light'?'light-court':'classic',player:0});
  const prior=panel.querySelector('[data-material-state="prior"]'),material=panel.querySelector('.native-picker-material'),
    candidate=prior||panel.querySelector('[data-action-id]'),control=candidate.querySelector('.native-picker-face')||candidate,controlRect=rect(control),root=rect(stage),
    hit=document.elementFromPoint(controlRect.left+controlRect.width/2,controlRect.top+controlRect.height/2),
    title=panel.querySelector('h3'),list=panel.querySelector('.prompt-actions'),footer=panel.querySelector('.button-row.native-effect-confirm'),fieldTab=panel.querySelector('[data-view-field]'),fieldTabRect=rect(fieldTab),
    tabHit=document.elementFromPoint(fieldTabRect.left+fieldTabRect.width/2,fieldTabRect.top+fieldTabRect.height/2);
  let clicked=false;control.addEventListener('click',()=>clicked=true);hit?.click();
  const controls=[...footer.querySelectorAll('button')].map(button=>{
    const bounds=rect(button),target=document.elementFromPoint(bounds.left+bounds.width/2,bounds.top+bounds.height/2);
    let activated=false;button.addEventListener('click',()=>activated=true);target?.click();
    return {bounds,label:button.textContent,confirm:button.hasAttribute('data-submit-actions'),reachable:button===target||button.contains(target),activated,disabled:button.disabled};
  });
  const aiStatus=panel.querySelector('.ai-status'),aiControls=panel.querySelector('.native-ai-controls'),aiResume=aiControls?.querySelector('[data-ai-pause]'),aiBounds=aiResume&&rect(aiResume),
    aiHit=aiBounds&&document.elementFromPoint(aiBounds.left+aiBounds.width/2,aiBounds.top+aiBounds.height/2);
  let aiActivated=false;if(aiResume){aiResume.addEventListener('click',()=>aiActivated=true);aiHit?.click();}
  const mixedCards=entry.mixedHidden?[...panel.querySelectorAll('[data-action-id]')].map(button=>{
    const face=button.querySelector('.native-picker-face'),bounds=face&&rect(face),style=face&&getComputedStyle(face),
      target=bounds&&document.elementFromPoint(bounds.left+bounds.width/2,bounds.top+bounds.height/2);
    let clickedId=null;button.addEventListener('click',()=>clickedId=button.dataset.actionId);target?.click();
    return {id:button.dataset.actionId,nativeCard:button.dataset.nativeCard,selected:button.dataset.nativeSelected,
      bounds:rect(button),face:bounds,reachable:!!face&&(face===target||face.contains(target)),clickedId,
      outlineStyle:style?.outlineStyle,outlineWidth:parseFloat(style?.outlineWidth)||0,outlineColor:style?.outlineColor,objectFit:style?.objectFit,source:face?.getAttribute('src'),label:button.getAttribute('aria-label')};
  }):null;
  const mandatory=[...panel.querySelectorAll('[data-mandatory-material]')].map(button=>{
    const face=button.querySelector('.native-picker-face'),bounds=rect(face),target=document.elementFromPoint(bounds.left+bounds.width/2,bounds.top+bounds.height/2);
    return {bounds:rect(button),face:bounds,reachable:face===target||face.contains(target),selected:button.dataset.nativeSelected,state:button.dataset.materialState,label:button.getAttribute('aria-label'),response:button.getAttribute('data-action-id'),disabled:button.disabled};
  });
  results.push({theme,width,height,pausedAI:entry.pausedAI,field:entry.field,kind:entry.kind,confirmLeft:entry.confirmLeft,scenario:entry.scenario,mandatory,titleText:title?.textContent,mixedCards,root,control:controlRect,hit:hit?.outerHTML.slice(0,200),reachable:control===hit||control.contains(hit),clicked,disabled:control.disabled||false,prior:prior&&{selected:prior.dataset.nativeSelected,label:prior.getAttribute('aria-label')},material:material&&material.textContent,title:title&&rect(title),list:list&&rect(list),footer:footer&&rect(footer),panel:rect(panel),controls,fieldTab:fieldTabRect,tabReachable:fieldTab===tabHit||fieldTab.contains(tabHit),aiStatus:aiStatus&&rect(aiStatus),aiControls:aiControls&&rect(aiControls),aiResume:aiResume&&{bounds:aiBounds,reachable:aiResume===aiHit||aiResume.contains(aiHit),activated:aiActivated,disabled:aiResume.disabled,label:aiResume.textContent},redundant:!!panel.querySelector('.native-field-selection-info,[data-show-materials]'),clock:rect(document.querySelector('.native-duel-clock:not([hidden])')),phase:rect(document.querySelector('.native-turn')),hint:hint.hidden?null:rect(hint)});
  clock.dispose();
}
document.querySelector('#material-result').textContent=JSON.stringify(results);
},{once:true});</script></body></html>`);
    const output=await dumpChromiumDOM(fixture,{resultId:'material-result',windowSize:'1400,1000',signal:t.signal}),results=JSON.parse(output.match(/<pre id="material-result">(.*?)<\/pre>/s)[1]);
    assert.equal(results.length,318);
    for(const result of results) {
      const context=JSON.stringify({theme:result.theme,width:result.width,kind:result.kind,field:result.field,pausedAI:result.pausedAI,scenario:result.scenario});
      assert.equal(result.disabled,false,context);assert.equal(result.reachable,true,context+' '+JSON.stringify(result));assert.equal(result.clicked,true,context);
      assert.ok(result.control.left>=result.root.left&&result.control.right<=result.root.right&&result.control.top>=result.root.top&&result.control.bottom<=result.root.bottom,context);
      assert.equal(result.redundant,false,context+': no intermediate field instruction block');
      const separate=(a,b)=>a.right<=b.left+.02||b.right<=a.left+.02||a.bottom<=b.top+.02||b.bottom<=a.top+.02;
      assert.ok(separate(result.clock,result.phase),context+': the active clock and turn label remain separate');
      assert.ok(separate(result.clock,result.panel),context+': the picker does not cover the active player and countdown '+JSON.stringify(result));
      assert.equal(result.tabReachable,true,context+': the field-view tab stays reachable');
      assert.ok(separate(result.clock,result.fieldTab),context+': the field-view tab leaves the operation status clear');
      if(result.hint) {
        assert.ok(separate(result.clock,result.hint),context+': operation and instruction status stay separate');
        assert.ok(separate(result.hint,result.panel),context+': the visible instruction stays above the picker');
        assert.ok(separate(result.hint,result.fieldTab),context+': the field-view tab leaves the instruction clear');
      }
      if(result.pausedAI) {
        assert.equal(result.aiResume.label,'继续 AI',context);assert.equal(result.aiResume.disabled,false,context);
        assert.equal(result.aiResume.reachable,true,context+': manual takeover keeps the resume button reachable');assert.equal(result.aiResume.activated,true,context);
        for(const status of [result.clock,result.phase,result.hint].filter(Boolean))for(const area of [result.aiStatus,result.aiControls])
          assert.ok(separate(status,area),context+': AI pause status and controls leave the duel status clear '+JSON.stringify(result));
        assert.ok(separate(result.aiStatus,result.aiControls)&&separate(result.aiControls,result.fieldTab),context+': AI status, resume and field-view controls stay separate');
      }
      assert.ok(result.title.bottom<=result.list.top&&result.list.bottom<=result.footer.top,context+': instructions, candidates and confirmation do not overlap');
      assert.equal(result.controls.length,result.scenario==='finish-only'?1:2,context+': only native permitted controls remain available');
      assert.equal(result.controls[0].confirm,result.scenario==='finish-only'||result.confirmLeft,context+': confirmation ordering follows the preference');
      if(result.scenario==='mandatory-synchro') {
        assert.equal(result.mandatory.length,1,context);const fixed=result.mandatory[0];
        assert.equal(fixed.response,null,context+': a fixed material never receives a selectable response ID');
        assert.equal(fixed.selected,'true',context);assert.equal(fixed.state,'mandatory',context);assert.match(fixed.label,/固定素材.*不可撤回/);
        assert.ok(result.titleText.includes('1只调整＋1只以上调整以外的怪兽'),context+': the native A/B material instruction stays visible');
        assert.equal(fixed.reachable,true,context+': the fixed card remains available for inspection');
        assert.ok(result.title.bottom<=fixed.face.top&&fixed.face.bottom<=result.footer.top,context+': fixed card face remains between the title and footer '+JSON.stringify({title:result.title,face:fixed.face,list:result.list,footer:result.footer}));
      } else if(result.scenario==='finish-only') {
        assert.equal(result.controls[0].label,'完成选择',context);assert.match(result.titleText,/逐张选择素材/);assert.match(result.titleText,/已选 2 张/);
        assert.doesNotMatch(result.controls.map(control=>control.label).join(' '),/取消/,context+': finish permission does not imply cancellation');
      } else if(result.scenario==='zero-optional') {
        assert.match(result.titleText,/最多选择 2 张/);assert.match(result.titleText,/已选 0 张/);
        assert.equal(result.controls.find(control=>control.confirm).disabled,false,context+': choosing zero cards can be confirmed');
      }
      for(const control of result.controls) {
        assert.equal(control.disabled,false,context);assert.equal(control.reachable,true,context);assert.equal(control.activated,true,context);
        assert.ok(control.bounds.top>=result.footer.top&&control.bounds.bottom<=result.panel.bottom&&control.bounds.left>=result.panel.left&&control.bounds.right<=result.panel.right,context+': controls stay within the bottom of the picker');
        assert.ok(control.bounds.top>=result.list.bottom,context+': controls do not cover candidate cards');
      }
      if(result.kind===26){assert.equal(result.prior.selected,'true');assert.match(result.prior.label,/撤回素材/);assert.equal(result.material,'已选 · 点击撤回');}
      else if(result.kind===20)assert.equal(result.material,'解放值 1');
      if(result.mixedCards) {
        const [publicCard,selected,unselected]=result.mixedCards;
        assert.deepEqual(result.mixedCards.map(card=>card.id),['public','hidden-1','hidden-2'],context);
        for(const card of result.mixedCards) {
          assert.equal(card.nativeCard,'true',context+': every candidate uses the native card layout');
          assert.ok(card.face?.width>0&&card.face.height>0,context+': every candidate retains a card face or back');
          assert.equal(card.reachable,true,context+': each physical candidate face remains independently clickable');
          assert.equal(card.clickedId,card.id,context+': the clicked face retains its own response ID');
          for(const size of ['width','height']) {
            assert.ok(Math.abs(card.bounds[size]-publicCard.bounds[size])<.02,context+': public and unknown candidate buttons have equal dimensions');
            assert.ok(Math.abs(card.face[size]-publicCard.face[size])<.02,context+': public faces and unknown backs have equal dimensions');
          }
        }
        assert.equal(publicCard.selected,'false',context);assert.equal(selected.selected,'true',context);assert.equal(unselected.selected,'false',context);
        const transparent=color=>color==='transparent'||/[,/]\s*0(?:\.0+)?\s*\)$/.test(color);
        assert.equal(selected.outlineStyle,'solid',context+': the selected unknown card displays its native selection border');
        assert.ok(selected.outlineWidth>0&&!transparent(selected.outlineColor),context+': the selected card border has positive width and visible color');
        // CSS can retain the initial medium (3px) width while style:none
        // suppresses drawing. Test the visible border, not that dormant width.
        assert.ok(unselected.outlineStyle==='none'||unselected.outlineWidth===0||transparent(unselected.outlineColor),context+': the other unknown physical card has no visible selection border');
        for(const card of [selected,unselected]) {
          assert.equal(card.label,'未知卡片',context);assert.doesNotMatch(card.source,/\/(?:card-image|card-art)\//,context);
          assert.equal(card.objectFit,'fill',context+': the native sleeve covers the full physical card rectangle');
        }
      }
    }
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});
