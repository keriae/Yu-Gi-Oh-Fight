/** Shipping application and CSS keep native field choices reachable. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';

const directory=fileURLToPath(new URL('../../../clients/web/',import.meta.url));

test('field controls and the candidate alternate remain reachable in both themes and short windows',{timeout:60000},async t=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-field-selection-layout-'));
  try {
    const index=fs.readFileSync(path.join(directory,'index.html'),'utf8'),
      css=[...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match=>
        fs.readFileSync(path.join(directory,match[1]),'utf8').replaceAll('/assets/',pathToFileURL(path.join(directory,'assets')).href+'/')).join('\n'),
      app=fs.readFileSync(path.join(directory,'app.js'),'utf8').replace(/^init\(\);\s*$/m,'')
        .replace(/from\s+(["'])\.\/([^"']+)\1/g,(_match,quote,name)=>`from ${quote}${pathToFileURL(path.join(directory,name)).href}${quote}`);
    for(const [width,height,windowSize] of [[1280,720,'1350,900'],[640,360,'700,530']]) {
      const module=path.join(temporary,`application-${width}.mjs`),fixture=path.join(temporary,`field-${width}.html`);
      fs.writeFileSync(module,app+`
const results=[],requests=[],pending=[];
render=()=>updateActionPanel();playDuelSound=()=>{};duelStateResourcesReady=()=>true;
run=callback=>{const result=callback();pending.push(Promise.resolve(result));return result;};
cardGridImageURL=()=>${JSON.stringify(pathToFileURL(path.join(directory,'card-back.svg')).href)};
const rectangle=element=>{if(!element)return null;const r=element.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
const measure=button=>{
  if(!button)return null;
  const bounds=rectangle(button),style=getComputedStyle(button),hit=document.elementFromPoint(bounds.left+bounds.width/2,bounds.top+bounds.height/2);
  return {bounds,visible:style.display!=='none'&&style.visibility!=='hidden'&&Number(style.opacity)>0,disabled:button.disabled,reachable:button===hit||button.contains(hit)};
};
const clickAt=button=>{
  const r=rectangle(button),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
  if(button===hit||button.contains(hit))hit.click();
};
const escapeFrom=button=>{
  button.focus({preventScroll:true});
  const focused=document.activeElement===button,event=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});
  button.dispatchEvent(event);return {focused,prevented:event.defaultPrevented};
};
const cards=Array.from({length:3},(_,sequence)=>({code:89631139,player:0,location:4,sequence,position:1,name:'场上卡片 '+sequence,type:0x11,level:8,atk:3000,def:2500}));
const zones=()=>({hand:[],monster:cards,spell:[],deck:[],extra:[],grave:[],banished:[]});
api=async(url,method,body)=>{
  requests.push({url,method,body});
  return {...S.duel,revision:S.duel.revision+1,prompt:{id:'after-empty',kind:13,title:'选择',min:1,max:1,player:'A',controller:'A',actions:[{id:'no',kind:'no',label:'否'},{id:'yes',kind:'yes',label:'是'}]}};
};
const panel=$('#action-panel'),hint=$('#native-prompt-hint');panel.animate=undefined;
for(const theme of ['classic','light']) {
  S.theme=theme;setTheme(theme);
  Object.assign(S,{user:{id:'A'},route:'duel',duelEpoch:0,accountEpoch:0,preferences:{client_settings:{}},
    aiPaused:false,aiError:null,aiBusy:false,actionSubmitting:false,actionOpen:false,fieldView:false,popupFieldHidden:false,
    duelConfirmEvent:null,contextActions:null,contextRef:null,contextAnchor:null,contextCardKind:null,choices:[],
    chainEffectActions:null,chainEffectPromptId:null,duelConnection:'connected',duelActionUncertain:false,
    duelResourcesPreparing:false,duelResourceError:'',duelSelectionClick:null});
  for(const card of cards)S.cards.set(card.code,card);
  const waiting={id:'field-'+theme,revision:1,turn:1,status:'playing',mode:'match',phase:'主要阶段1',events:[],log:[],
    board:{viewer_side:0},players:[{id:'A',ai:false,zones:zones()},{id:'B',ai:false,zones:zones()}],
    prompt:{id:'waiting',kind:11,player:'B',controller:'B',actions:[]}};
  S.duel=waiting;
  applyState({...waiting,revision:2,prompt:{id:'field-choice',kind:15,title:'请选择场上的卡片',min:1,max:2,cancelable:true,
    player:'A',controller:'A',actions:[...cards.map((card,index)=>({id:'card-'+index,kind:'select',label:card.name,card})),{id:'cancel',kind:'cancel',label:'取消'}]}},{resourcesReady:true});
  const result={theme,width:${width},height:${height},stage:rectangle($('.client-stage')),viewport:{width:innerWidth,height:innerHeight},
    initial:{mode:panel.dataset.mode,field:S.fieldView,hidden:panel.hidden,hintHidden:hint.hidden,hintText:hint.textContent,hint:rectangle(hint),
      confirm:!!panel.querySelector('[data-submit-actions]'),cancel:measure(panel.querySelector('[data-skip-duel-action]')),nativeCancel:panel.querySelector('[data-skip-duel-action]')?.dataset.fixedAction,
      cardButtons:panel.querySelectorAll('[data-action-id]').length,candidates:measure(panel.querySelector('[data-view-candidates]'))}};
  chooseDuelAction('card-0',{source:'keyboard',inspect:false});
  result.partial={mode:panel.dataset.mode,choices:[...S.choices],confirm:measure(panel.querySelector('[data-submit-actions]')),nativeConfirm:panel.querySelector('[data-submit-actions]')?.dataset.fixedAction,
    hintHidden:hint.hidden,hintText:hint.textContent,candidates:measure(panel.querySelector('[data-view-candidates]'))};
  const before=requests.length;
  clickAt(panel.querySelector('[data-view-candidates]'));
  result.candidateView={mode:panel.dataset.mode,field:S.fieldView,hidden:panel.hidden,choices:[...S.choices],cardButtons:panel.querySelectorAll('[data-action-id]').length,
    returnControl:measure(panel.querySelector('[data-select-on-field]')),viewTab:measure(panel.querySelector('[data-view-field]')),hint:hint.hidden?null:rectangle(hint)};
  clickAt(panel.querySelector('[data-select-on-field]'));
  result.returned={mode:panel.dataset.mode,field:S.fieldView,choices:[...S.choices],requests:requests.length-before,hintHidden:hint.hidden};
  applyState({...S.duel,revision:S.duel.revision+1,prompt:{id:'noncancelable-field',kind:15,title:'选择后只能确认',min:1,max:2,cancelable:false,
    player:'A',controller:'A',actions:cards.map((card,index)=>({id:'card-'+index,kind:'select',label:card.name,card}))}},{resourcesReady:true});
  clickAt(panel.querySelector('[data-view-candidates]'));
  chooseDuelAction('card-0',{source:'keyboard',inspect:false});
  const beforeEscape=requests.length,foldKey=escapeFrom(panel.querySelector('[data-action-id="card-0"]'));
  result.focusedEscape={fold:{...foldKey,mode:panel.dataset.mode,hidden:S.popupFieldHidden,choices:[...S.choices],requests:requests.length-beforeEscape}};
  const returnKey=escapeFrom(panel.querySelector('[data-return-selection]'));
  result.focusedEscape.returned={...returnKey,mode:panel.dataset.mode,hidden:S.popupFieldHidden,choices:[...S.choices],requests:requests.length-beforeEscape};
  applyState({...S.duel,revision:S.duel.revision+1,prompt:{id:'cancelable-field',kind:15,title:'可取消的场上选择',min:0,max:2,cancelable:true,
    player:'A',controller:'A',actions:[...cards.map((card,index)=>({id:'card-'+index,kind:'select',label:card.name,card})),{id:'cancel',kind:'cancel',label:'取消'}]}},{resourcesReady:true});
  const cancelKey=escapeFrom(panel.querySelector('[data-view-candidates]'));
  await Promise.all(pending.splice(0));
  result.focusedEscape.cancel={...cancelKey,submission:requests.at(-1)};
  applyState({...S.duel,revision:S.duel.revision+1,prompt:{id:'empty-optional',kind:15,title:'没有可选卡片，可以确认完成',min:0,max:0,cancelable:false,
    player:'A',controller:'A',actions:[]}},{resourcesReady:true});
  result.empty={mode:panel.dataset.mode,field:S.fieldView,confirm:measure(panel.querySelector('[data-submit-actions]')),cancel:!!panel.querySelector('[data-cancel-actions],[data-skip-duel-action]'),
    candidates:!!panel.querySelector('[data-view-candidates]'),hintHidden:hint.hidden};
  clickAt(panel.querySelector('[data-submit-actions]'));await Promise.all(pending.splice(0));
  result.empty.submission=requests.at(-1);
  results.push(result);
  for(const ghost of document.querySelectorAll('[data-popup-ghost]')){for(const animation of ghost.getAnimations())animation.cancel();ghost.remove();}
}
$('#field-layout-result').textContent=JSON.stringify(results);
`);
      fs.writeFileSync(fixture,`<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta name="theme-color"><style>${css}
#action-panel,#action-panel *{transition:none!important;animation:none!important}</style></head><body>
<div class="client-stage in-duel" style="position:relative!important;inset:auto!important;width:${width}px!important;height:${height}px!important;transform:none!important;--cw:${width}px;--ch:${height}px;--stage-scale:1">
<div class="native-duel"><div id="duel-scene" style="width:${width}px;height:${height}px"></div><div class="native-turn">回合1　主要阶段1</div>
<div id="native-prompt-hint" class="native-prompt-hint"></div><aside id="action-panel" class="panel native-action-panel"></aside></div></div>
<div id="modal-root"></div><div id="toast"></div><pre id="field-layout-result"></pre>
<script>window.onerror=message=>{document.querySelector('#field-layout-result').textContent=JSON.stringify([{error:String(message)}]);};window.onunhandledrejection=event=>{document.querySelector('#field-layout-result').textContent=JSON.stringify([{error:String(event.reason)}]);};</script>
<script type="module" src="${pathToFileURL(module).href}"></script></body></html>`);
      const output=await dumpChromiumDOM(fixture,{resultId:'field-layout-result',windowSize,signal:t.signal}),
        results=JSON.parse(output.match(/<pre id="field-layout-result">(.*?)<\/pre>/s)[1]);
      assert.equal(results[0].error,undefined,results[0].error);assert.equal(results.length,2);
      for(const result of results) {
        const context=`${result.theme}/${width}x${height}`;
        const reachable=(measurement,label)=>{
          assert.ok(measurement?.visible,context+': '+label+' is visible');
          assert.ok(measurement.reachable,context+': '+label+' wins the browser hit test');
          assert.equal(measurement.disabled,false,context+': '+label+' is enabled');
          const r=measurement.bounds;
          assert.ok(r.width>0&&r.height>0,context+': '+label+' has geometry');
          assert.ok(r.left>=result.stage.left-.5&&r.right<=result.stage.right+.5&&r.top>=result.stage.top-.5&&r.bottom<=result.stage.bottom+.5,
            context+': '+label+' fits the scene');
          assert.ok(r.left>=0&&r.top>=0&&r.right<=result.viewport.width+.5&&r.bottom<=result.viewport.height+.5,
            context+': '+label+' fits the browser viewport');
        };
        assert.equal(result.initial.mode,'field-select',context);assert.equal(result.initial.field,true);
        assert.equal(result.initial.hidden,false);assert.equal(result.initial.hintHidden,false);assert.match(result.initial.hintText,/请选择场上的卡片/);
        const hint=result.initial.hint;
        assert.ok(hint.width>0&&hint.height>0&&hint.left>=result.stage.left-.5&&hint.right<=result.stage.right+.5&&hint.top>=result.stage.top-.5&&hint.bottom<=result.stage.bottom+.5,
          context+': the top instruction fits the visible scene');
        assert.equal(result.initial.confirm,false,context+': an incomplete selection has no native decide button');
        assert.equal(result.initial.nativeCancel,'cancel');assert.equal(result.initial.cardButtons,0);
        reachable(result.initial.cancel,'native cancel');reachable(result.initial.candidates,'candidate button');
        assert.equal(result.partial.nativeConfirm,'decide');reachable(result.partial.confirm,'native decide');reachable(result.partial.candidates,'candidate button after selecting');
        assert.deepEqual(result.partial.choices,['card-0']);assert.equal(result.partial.hintHidden,false);
        assert.match(result.partial.hintText,/已选 1 张/);
        assert.equal(result.candidateView.mode,'selection');assert.equal(result.candidateView.field,false);assert.equal(result.candidateView.hidden,false);
        assert.equal(result.candidateView.cardButtons,3);assert.deepEqual(result.candidateView.choices,['card-0']);
        reachable(result.candidateView.returnControl,'return to field');
        reachable(result.candidateView.viewTab,'field view tab');
        const separate=(a,b)=>a.right<=b.left+.5||b.right<=a.left+.5||a.bottom<=b.top+.5||b.bottom<=a.top+.5;
        assert.ok(separate(result.candidateView.returnControl.bounds,result.candidateView.viewTab.bounds),context+': field controls do not overlap');
        if(result.candidateView.hint)assert.ok(separate(result.candidateView.returnControl.bounds,result.candidateView.hint),context+': return control leaves the instruction visible');
        assert.deepEqual(result.returned,{mode:'field-select',field:true,choices:['card-0'],requests:0,hintHidden:false});
        assert.deepEqual(result.focusedEscape.fold,{focused:true,prevented:true,mode:'field',hidden:true,choices:['card-0'],requests:0});
        assert.deepEqual(result.focusedEscape.returned,{focused:true,prevented:true,mode:'selection',hidden:false,choices:['card-0'],requests:0});
        assert.equal(result.focusedEscape.cancel.focused,true);assert.equal(result.focusedEscape.cancel.prevented,true);
        assert.equal(result.focusedEscape.cancel.submission.method,'POST');assert.equal(result.focusedEscape.cancel.submission.body.prompt_id,'cancelable-field');
        assert.deepEqual(result.focusedEscape.cancel.submission.body.action_ids,['cancel']);
        assert.equal(result.empty.mode,'field-select');assert.equal(result.empty.field,true);assert.equal(result.empty.cancel,false);assert.equal(result.empty.candidates,false);
        reachable(result.empty.confirm,'empty selection decide');assert.equal(result.empty.hintHidden,false);
        assert.equal(result.empty.submission.method,'POST');assert.equal(result.empty.submission.body.prompt_id,'empty-optional');
        assert.deepEqual(result.empty.submission.body.action_ids,[]);
      }
    }
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});
