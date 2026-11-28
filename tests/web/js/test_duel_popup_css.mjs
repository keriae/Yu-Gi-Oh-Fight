/** Real Chromium cascade check using shipping styles and popup decoration. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {dumpChromiumDOM} from './helpers/chromium-layout.mjs';
import {resolveDuelSceneId} from '../../../clients/web/duel-scenes.js';

const directory=fileURLToPath(new URL('../../../clients/web/',import.meta.url));
// The native headless window can gain focus after load. A virtual-time
// budget lets dump-dom wait for that native focus event before reading CSS.
const dumpKeyboardMeasuredDOM=(fixture,options)=>dumpChromiumDOM(fixture,{
  ...options,spawnBrowser:(browser,args,spawnOptions)=>spawn(browser,['--virtual-time-budget=1000',...args],spawnOptions),
});
// Programmatic focus inherits focus-visible from the previous focus target.
// An editable origin gives CSS measurements a native keyboard-visible state
// without depending on the headless window's initial input modality.
const keyboardFocusFixture=`
async function waitForNativeWindowFocus(){
  if(document.hasFocus())return;
  await new Promise(resolve=>{
    const focused=()=>{clearTimeout(deadline);window.removeEventListener('focus',focused);resolve();};
    const deadline=setTimeout(focused,500);
    window.addEventListener('focus',focused);window.focus();
  });
}
await waitForNativeWindowFocus();
const keyboardFocusOrigin=document.createElement('input');
keyboardFocusOrigin.type='text';keyboardFocusOrigin.tabIndex=-1;
keyboardFocusOrigin.style.cssText='position:fixed;left:-100px;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
document.body.appendChild(keyboardFocusOrigin);
function focusForKeyboardMeasurement(element){
  keyboardFocusOrigin.focus({preventScroll:true});
  const originFocused=document.activeElement===keyboardFocusOrigin,originVisible=keyboardFocusOrigin.matches(':focus-visible');
  element.focus({preventScroll:true});
  return {documentFocused:document.hasFocus(),originFocused,originVisible,targetFocused:document.activeElement===element,visible:element.matches(':focus-visible')};
}
`;

test('projected native card commands escape global popup and cream-button styles in both themes',{timeout:30000},async t=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-command-css-'));
  try {
    const index=fs.readFileSync(path.join(directory,'index.html'),'utf8'),
      sheets=[...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match=>match[1]),
      atlas=pathToFileURL(fileURLToPath(new URL('../../../shared/content/client-ui/duel-scenes/action-glyphs-v2.png',import.meta.url))).href,
      css=sheets.map(name=>fs.readFileSync(path.join(directory,name),'utf8').replaceAll('/assets/duel-scenes/action-glyphs-v2.png',atlas).replaceAll('/assets/',pathToFileURL(path.join(directory,'assets')).href+'/')).join('\n'),
      source=fs.readFileSync(path.join(directory,'duel-ui.js'),'utf8').replaceAll('export function ','function '),
      fixture=path.join(temporary,'commands.html');
    fs.writeFileSync(fixture,`<!doctype html><html data-theme="light"><head><style>${css}\n#action-panel,#action-panel *{transition:none!important;animation:none!important}</style></head><body>
<div class="client-stage in-duel" style="position:relative!important;inset:auto!important;width:1280px!important;height:720px!important;transform:none!important;--cw:1280px;--ch:720px"><div class="native-duel"><div id="duel-scene" style="width:1280px;height:720px"></div><aside id="action-panel" class="panel native-action-panel"></aside></div></div><pre id="command-result"></pre>
<script>window.addEventListener('load',async()=>{
${source}\n${keyboardFocusFixture}
const panel=document.querySelector('#action-panel'),host=document.querySelector('#duel-scene'),results=[],card={code:89631139,player:0,location:2,sequence:0,position:1};
for(const theme of ['classic','light']) {
  document.documentElement.dataset.theme=theme;panel.dataset.mode='context';
  const prompt={id:theme,kind:11,min:1,max:1,actions:[{id:'activate',kind:'activate',card},{id:'summon',kind:'summon',card},{id:'set',kind:'set',card}]};
  panel.innerHTML='<div class="prompt-actions native-card-commands">'+nativeDuelCommandGroups(prompt.actions).map(({slot,actions})=>'<button class="native-card-command" data-native-command="'+actions[0].kind+'" data-action-id="'+actions[0].id+'"><i class="native-command-glyph" style="'+nativeDuelCommandGlyph(slot)+'"></i><span class="native-command-caption">发动效果</span></button>').join('')+'</div>';
  layoutDuelPopup(panel,host,{prompt,mode:'context',player:0,scene:theme==='light'?'light-court':'classic',anchor:{anchorX:700,anchorY:580,bounds:{left:650,right:750,top:500,bottom:670}}});
  const buttons=[...panel.querySelectorAll('button')],button=buttons[0],caption=button.querySelector('span'),glyph=button.querySelector('i'),style=getComputedStyle(button),root=getComputedStyle(panel),scale=duelPopupScale(measureDuelViewport(host));
  const captionState=()=>{const computed=getComputedStyle(caption);return {opacity:computed.opacity,visibility:computed.visibility,background:computed.backgroundColor};};
  const result={theme,commandRow:panel.dataset.nativeCommandRow,root:{background:root.backgroundColor,image:root.backgroundImage,border:root.borderTopWidth,shadow:root.boxShadow,pointer:root.pointerEvents},button:{width:style.width,height:style.height,radius:style.borderRadius,pointer:style.pointerEvents,color:style.color,background:style.backgroundColor},caption:{position:getComputedStyle(caption).position,top:getComputedStyle(caption).top,width:getComputedStyle(caption).width},captionIdle:captionState(),glyph:{width:getComputedStyle(glyph).width,image:getComputedStyle(glyph).maskImage},step:(buttons[1].getBoundingClientRect().left-button.getBoundingClientRect().left)/scale,top:panel.getBoundingClientRect().top,bottom:panel.getBoundingClientRect().bottom};
  result.focus=focusForKeyboardMeasurement(button);result.focusVisible=result.focus.visible;result.captionFocused=captionState();
  button.blur();result.captionBlurred=captionState();results.push(result);
}
document.querySelector('#command-result').textContent=JSON.stringify(results);
},{once:true});
</script></body></html>`);
    const output=await dumpKeyboardMeasuredDOM(fixture,{resultId:'command-result',signal:t.signal}),results=JSON.parse(output.match(/<pre id="command-result">(.*?)<\/pre>/s)[1]);
    for(const result of results) {
      assert.equal(result.commandRow,'true');
      assert.deepEqual(result.root,{background:'rgba(0, 0, 0, 0)',image:'none',border:'0px',shadow:'none',pointer:'none'});
      assert.equal(result.button.width,'96px');assert.equal(result.button.height,'96px');assert.equal(result.button.radius,'50%');assert.equal(result.button.pointer,'auto');
      assert.deepEqual(result.caption,{position:'absolute',top:'103px',width:'116px'});
      assert.deepEqual(result.captionIdle,{opacity:'0',visibility:'hidden',background:'rgba(0, 0, 0, 0)'},result.theme+': idle commands retain only their glyphs');
      assert.deepEqual(result.focus,{documentFocused:true,originFocused:true,originVisible:true,targetFocused:true,visible:true},result.theme+': native editable focus transfers to the real command');
      assert.equal(result.focusVisible,true,result.theme+': keyboard focus engages the shipping focus-visible selector');
      assert.deepEqual(result.captionFocused,{opacity:'0.78',visibility:'visible',background:'rgba(0, 0, 0, 0)'},result.theme+': focused command shows a translucent caption without a plate');
      assert.deepEqual(result.captionBlurred,result.captionIdle,result.theme+': leaving the command hides its caption');
      assert.ok(Math.abs(result.step-124)<.1);assert.ok(result.top>=0 && result.bottom<500,'commands keep the selected hand card visible');
      assert.match(result.glyph.image,/action-glyphs-v2\.png/);assert.ok(parseFloat(result.glyph.width)>50);
      if(result.theme==='light'){assert.equal(result.button.color,'rgb(234, 215, 177)');assert.equal(result.button.background,'rgba(59, 67, 84, 0.56)');}
    }
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});

test('duel glass retains native scene colours and adventure materials without changing routing or card geometry',{timeout:30000},async t=>{
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ygo-popup-css-'));
  try {
    const index=fs.readFileSync(path.join(directory,'index.html'),'utf8'),
      sheets=[...index.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="\/([^"]+)"/g)].map(match=>match[1]),
      css=sheets.map(name=>fs.readFileSync(path.join(directory,name),'utf8').replaceAll('/assets/',pathToFileURL(path.join(directory,'assets')).href+'/')).join('\n'),
      popup=fs.readFileSync(path.join(directory,'duel-ui.js'),'utf8').replaceAll('export function ','function '),
      controls=fs.readFileSync(path.join(directory,'duel-controls.js'),'utf8').replace(/^import .*;\s*$/m,'').replaceAll('export function ','function '),
      sceneRouting=fs.readFileSync(path.join(directory,'duel-scenes.js'),'utf8').replaceAll('export function ','function ').replaceAll('export const ','const '),
      application=fs.readFileSync(path.join(directory,'app.js'),'utf8'),
      appSceneRouting=application.match(/function duelSceneId\(\) \{[\s\S]*?\n\}/)?.[0],
      appLayout=application.slice(application.indexOf('function layoutCurrentDuelPopup()'),application.indexOf('function bindDuelActions()')),
      html=`<!doctype html><html data-theme="light"><head><meta charset="utf-8"><style>${css}\n#action-panel,#action-panel *,.native-hud-button{transition:none!important;animation:none!important}</style></head><body>
<div class="client-stage in-duel" style="position:relative!important;inset:auto!important;width:1280px!important;height:720px!important;transform:none!important;--cw:1280px;--ch:720px"><div class="native-duel"><div id="duel-scene" style="width:1280px;height:720px"></div><div id="css-hud"></div><aside id="native-card-info" class="native-card-info"><h3>青眼白龙</h3><div class="native-card-stats"><img alt="卡片"><span>ATK <span class="native-duel-stat equal">3000</span><br>DEF <span class="native-duel-stat up">3500</span><br>等级 <span class="native-duel-stat down">6</span></span></div><p>卡片效果说明</p></aside><aside id="action-panel" class="panel native-action-panel"></aside></div></div><pre id="popup-result"></pre>
<script>window.addEventListener('load',async()=>{
${popup}\n${controls}\n${sceneRouting}\n${appSceneRouting}\n${appLayout}\n${keyboardFocusFixture}
const panel=document.querySelector('#action-panel'),host=document.querySelector('#duel-scene'),results=[],probe=document.createElement('span');
const duel=host.parentElement;
document.querySelector('#css-hud').innerHTML=renderNativeDuelControls({logOpen:true,effectCount:3,condition:'Duel',speedControls:true,accelerated:true});
const $=selector=>document.querySelector(selector),duelScene=null,S={user:{id:'test'},contextRef:null,contextAnchor:null,choices:[]};
let scenarioSettings;
function option(key){return scenarioSettings[key];}
function duelConfirmPrompt(){return null;}
function contextualDuelCardPrompt(){return null;}
document.body.appendChild(probe);
const canonical=color=>{probe.style.color=color;return getComputedStyle(probe).color;};
const token=key=>canonical(getComputedStyle(panel).getPropertyValue('--popup-'+key));
const pixels=color=>{const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const context=canvas.getContext('2d');context.fillStyle=color;context.fillRect(0,0,1,1);return [...context.getImageData(0,0,1,1).data];};
const alpha=color=>pixels(color)[3]/255;
const luminance=color=>pixels(color).slice(0,3).map(value=>{const x=value/255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;}).reduce((sum,value,index)=>sum+value*[.2126,.7152,.0722][index],0);
const contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
for(const theme of ['classic','light'])for(const config of [{scene_id:'classic',scene_3d:true},{scene_id:'duel-city',scene_3d:false},{scene_id:'battle-academy',scene_3d:true},{scene_id:'ancient-egypt',scene_3d:true},{scene_id:'duel-city',scene_3d:true},{scene_id:'skyscraper',scene_3d:true},{scene_id:'theme-default',scene_3d:true},{scene_id:'light-court',scene_3d:true}])for(const mode of ['context','zone','ai','selection','options','yes-no','position','phase','field-select','field']) {
  document.documentElement.dataset.theme=theme;
  S.theme=theme;
  scenarioSettings=config;
  duel.dataset.duelUiScene=config.scene_3d?resolveDuelSceneId(theme,config.scene_id):'classic';
  const scene=config.scene_id,card={code:89631139,name:'青眼白龙',type:mode==='selection'?0x1001001:1,level:8,lscale:3,player:0,location:2,sequence:0,position:mode==='selection'?2:1},
    kind=mode==='phase'?10:mode==='selection'||mode==='field-select'||mode==='field'?15:mode==='options'?14:mode==='yes-no'?13:mode==='position'?19:mode==='zone'?18:10,
    actions=mode==='phase'?[{id:'0',kind:'phase',label:'主要阶段 1'},{id:'1',kind:'end',label:'结束阶段'}]:mode==='yes-no'?[{id:'0',kind:'yes',label:'是'},{id:'1',kind:'no',label:'否'}]:[{id:'0',kind:'activate',label:'发动效果',card:kind===15||kind===19?card:undefined,position:1},{id:'1',kind:'cancel',label:'取消',card:kind===19?{...card,sequence:1}:undefined,position:4}],
    prompt={id:'css-'+mode,kind,title:'测试提示',min:1,max:2,ordered:mode==='selection',actions};
  panel.dataset.mode=['options','yes-no','position'].includes(mode)?'choice':mode==='phase'?'context':mode;
  panel.innerHTML=mode==='field'?'<button data-return-selection>返回</button>':mode==='field-select'?'<div class="button-row"><button data-submit-actions>确认</button><button data-reset-actions>取消</button></div>':'<header class="duel-popup-header"><h3>选择操作</h3></header><p class="ai-status">请确认当前操作</p><div class="prompt-actions">'+actions.map(action=>'<button data-action-id="'+action.id+'">'+(action.card?'<img src="" alt="卡片">':'')+'<span>'+action.label+'</span></button>').join('')+'</div><div class="button-row"><button class="primary">确认</button></div>'+(mode==='zone'?'<details class="duel-zone-alternatives"><summary>选择区域</summary></details>':'');
  if(mode==='selection')panel.querySelector('h3').textContent='「龙觉醒旋律」被发动时，是否连锁?';
  S.choices=mode==='selection'?['0']:[];
  S.duel={prompt,phase:'主要阶段 1',players:[{id:'test',zones:{}}],chains:[{number:2,at:{player:0,location:2,sequence:0}}],target_refs:[]};
  layoutCurrentDuelPopup();
  const heading=panel.querySelector('h3'),button=panel.querySelector('.prompt-actions button:not(.primary),[data-return-selection],[data-reset-actions]'),primary=panel.querySelector('button.primary,[data-submit-actions]'),status=panel.querySelector('.ai-status'),glyph=panel.querySelector('.native-phase-glyph'),summary=panel.querySelector('summary'),chain=panel.querySelector('.native-picker-chain'),order=panel.querySelector('.native-picker-order');
  const face=panel.querySelector('.native-picker-face'),scale=duelPopupScale(measureDuelViewport(host)),faceRect=face&&face.getBoundingClientRect(),
    metrics=element=>{if(!element)return null;const rect=element.getBoundingClientRect(),style=getComputedStyle(element);return {left:(rect.left-faceRect.left)/scale,top:(rect.top-faceRect.top)/scale,width:rect.width/scale,height:rect.height/scale,font:style.fontFamily,size:style.fontSize,weight:style.fontWeight,color:style.color};},
    numeric=face&&{order:metrics(order),orderImage:order&&getComputedStyle(order,'::before').backgroundImage,orderMask:order&&getComputedStyle(order,'::before').maskImage,level:metrics(panel.querySelector('[data-native-stat="level"] span')),levelIcon:metrics(panel.querySelector('[data-native-stat="level"] img')),pendulum:metrics(panel.querySelector('[data-native-stat="pendulum"] span')),pendulumIcon:metrics(panel.querySelector('[data-native-stat="pendulum"] img')),back:metrics(panel.querySelector('.native-picker-back')),tuner:metrics(panel.querySelector('.native-picker-tuner')),chain:metrics(chain)};
  const normalHud=duel.querySelector('[data-duel-settings]'),latchedHud=duel.querySelector('[data-duel-log]'),speedHud=duel.querySelector('[data-duel-speed]'),badge=duel.querySelector('.native-hud-badge'),hudGlyph=normalHud.querySelector('.native-hud-glyph'),
    hud={normal:getComputedStyle(normalHud).backgroundColor,color:getComputedStyle(normalHud).color,border:getComputedStyle(normalHud).borderTopColor,glyphFilter:getComputedStyle(hudGlyph).filter,latched:getComputedStyle(latchedHud).backgroundColor,latchedColor:getComputedStyle(latchedHud).color,latchedBorder:getComputedStyle(latchedHud).borderTopColor,speed:getComputedStyle(speedHud).backgroundColor,speedColor:getComputedStyle(speedHud).color,badge:getComputedStyle(badge).backgroundColor,badgeColor:getComputedStyle(badge).color};
  hud.normalContrast=contrast(hud.color,hud.normal);hud.latchedContrast=contrast(hud.latchedColor,hud.latched);
  // The atlas is white after brightness(0) invert(1), independently of the
  // button's CSS text color. Measure both the text and the actual icon color.
  hud.normalGlyphContrast=contrast('white',hud.normal);hud.latchedGlyphContrast=contrast('white',hud.latched);
  hud.pixels=Object.fromEntries(['normal','latched','speed','badge'].map(key=>[key,pixels(hud[key])]));
  const information=document.querySelector('#native-card-info'),reader={background:getComputedStyle(information).backgroundColor,border:getComputedStyle(information).borderTopColor,color:getComputedStyle(information).color,heading:getComputedStyle(information.querySelector('h3')).color,description:getComputedStyle(information.querySelector('p')).color,backdrop:getComputedStyle(information).backdropFilter,shadow:getComputedStyle(information).boxShadow};
  reader.pixels=pixels(reader.background);
  for(const state of ['equal','up','down']){reader[state]=getComputedStyle(information.querySelector('.native-duel-stat.'+state)).color;reader[state+'Contrast']=contrast(reader[state],reader.background);}
  const phaseColors=glyph?(getComputedStyle(button).backgroundImage.match(/rgba?[(][^)]*[)]/g)||[]):[],
    phaseGlyphContrast=glyph&&Math.min(...phaseColors.map(color=>contrast(getComputedStyle(glyph).color,color)));
  const hints=mode!=='context'?null:[...duel.querySelectorAll('.native-hud-button')].map(control=>{
    const hint=control.querySelector('.native-hud-tooltip'),stage=duel.closest('.client-stage').getBoundingClientRect(),idle=getComputedStyle(hint).display;
    const focus=focusForKeyboardMeasurement(control),focusVisible=focus.visible,style=getComputedStyle(hint),rect=hint.getBoundingClientRect(),focused=style.display;
    const value={name:control.dataset.duelControl,idle,focus,focusVisible,focused,hidden:hint.hidden,ariaHidden:hint.getAttribute('aria-hidden'),text:hint.textContent,label:control.getAttribute('aria-label'),contrast:contrast(style.color,style.backgroundColor),withinStage:rect.left>=stage.left&&rect.right<=stage.right&&rect.top>=stage.top&&rect.bottom<=stage.bottom};
    control.blur();value.afterBlur=getComputedStyle(hint).display;return value;
  });
  results.push({theme,scene,enabled:config.scene_3d,effectiveScene:panel.dataset.popupScene,mode,opacity:getComputedStyle(panel).opacity,panelBackground:getComputedStyle(panel).backgroundColor,panelAlpha:alpha(getComputedStyle(panel).backgroundColor),panelColor:getComputedStyle(panel).color,expectedText:token('text'),heading:heading&&getComputedStyle(heading).color,expectedHeading:token('heading'),button:button&&getComputedStyle(button).color,buttonBackground:button&&getComputedStyle(button).backgroundColor,buttonImage:button&&getComputedStyle(button).backgroundImage,buttonAlpha:button&&alpha(getComputedStyle(button).backgroundColor),primary:primary&&getComputedStyle(primary).color,primaryBackground:primary&&getComputedStyle(primary).backgroundColor,primaryAlpha:primary&&alpha(getComputedStyle(primary).backgroundColor),expectedPrimary:token('primary-text'),status:status&&getComputedStyle(status).color,glyph:glyph&&getComputedStyle(glyph).color,phaseCaption:glyph&&getComputedStyle(button.querySelector('span')).color,phaseGlyphContrast,summary:summary&&getComputedStyle(summary).color,expectedAccent:token('accent'),chain:chain&&{text:chain.textContent,color:getComputedStyle(chain).color},order:order&&order.textContent,numeric,hud,reader,hints});
  results.at(-1).backdrop=getComputedStyle(panel).backdropFilter;results.at(-1).framePseudo=getComputedStyle(panel,'::before').content;
  results.at(-1).frameShadow=getComputedStyle(panel).boxShadow;
  const medallion=panel.querySelector('.native-picker-head');
  results.at(-1).medallion=medallion&&{...metrics(medallion),radius:getComputedStyle(medallion).borderRadius,location:metrics(medallion.querySelector('.native-picker-location'))};
  results.at(-1).headingMetrics=heading&&face?metrics(heading):null;
}
document.querySelector('#popup-result').textContent=JSON.stringify(results);
},{once:true});
</script></body></html>`;
    assert.ok(appSceneRouting, 'The shipping app defines duel scene preference routing.');
    const fixture=path.join(temporary,'popup.html');fs.writeFileSync(fixture,html);
    const output=await dumpKeyboardMeasuredDOM(fixture,{resultId:'popup-result',signal:t.signal}),
      match=output.match(/<pre id="popup-result">(.*?)<\/pre>/s);
    assert.ok(match,'Chromium returned final computed popup styles.');
    const results=JSON.parse(match[1]);assert.equal(results.length,160);
    // Classic preserves ScenePalette.For colours beneath its glass. Light
    // changes materials while native routing, picker composition and stats stay.
    const palettes={
      classic:{panel:'rgb(11, 24, 33)',raised:'rgb(20, 38, 49)',action:'rgb(11, 52, 69)',edge:'rgb(43, 65, 77)',accent:'rgb(98, 214, 232)',readerEdge:'rgb(117, 99, 69)'},
      'battle-academy':{panel:'rgb(26, 40, 50)',raised:'rgb(42, 60, 71)',action:'rgb(61, 86, 100)',edge:'rgb(135, 155, 163)',accent:'rgb(164, 196, 209)',readerEdge:'rgb(135, 155, 163)'},
      'ancient-egypt':{panel:'rgb(41, 37, 30)',raised:'rgb(57, 51, 38)',action:'rgb(90, 73, 49)',edge:'rgb(162, 133, 88)',accent:'rgb(211, 178, 118)',readerEdge:'rgb(162, 133, 88)'},
      'duel-city':{panel:'rgb(22, 30, 38)',raised:'rgb(38, 48, 58)',action:'rgb(62, 58, 49)',edge:'rgb(133, 121, 102)',accent:'rgb(198, 174, 127)',readerEdge:'rgb(133, 121, 102)'}
    };
    palettes.skyscraper=palettes['duel-city'];
    const light={
      ink:'rgb(73, 83, 102)',cream:'rgb(236, 229, 216)',white:'rgb(255, 249, 236)',
      heading:'rgb(255, 242, 214)',gold:'rgb(227, 206, 165)',slate:'rgba(59, 67, 84, 0.56)',
      raised:'rgba(236, 229, 216, 0.82)',action:'rgba(76, 86, 107, 0.64)',
      panel:'rgba(43, 53, 72, 0.22)',aiPanel:'rgba(45, 54, 73, 0.58)',reader:'rgba(43, 53, 72, 0.68)',
      readerEdge:'rgba(196, 181, 149, 0.5)',hudEdge:'rgba(228, 212, 179, 0.6)',
      latched:'rgba(114, 101, 79, 0.7)',latchedEdge:'rgb(255, 228, 173)',
      field:'rgba(59, 67, 84, 0.56)',fieldDecide:'rgba(114, 101, 79, 0.64)'
    };
    // Complete every scenario before reporting failures, so one material
    // regression cannot hide a separate route, typography or geometry error.
    const failures=[];
    let checkingContext='';
    const check=Object.fromEntries(['equal','deepEqual','match','ok'].map(method=>[method,(...args)=>{
      try {assert[method](...args);} catch(error) {failures.push({context:checkingContext,error});}
    }]));
    const checkGlass=(actual,colour,opacity,label)=>{
      const expected=colour.match(/[\d.]+/g).slice(0,3).map(Number);
      // Canvas unpremultiplies translucent pixels with a one-channel rounding
      // allowance; compare native hue independently of CSS serialization.
      check.ok(actual.slice(0,3).every((value,index)=>Math.abs(value-expected[index])<=1),label+': native scene colour stays intact');
      check.ok(Math.abs(actual[3]/255-opacity)<.005,label+': material reveals the battlefield');
    };
    for(const result of results) {
      const context=`${result.theme}/${result.scene}/${result.enabled?'3d':'2d'}/${result.mode}`;
      checkingContext=context;
      check.equal(result.effectiveScene,result.enabled?resolveDuelSceneId(result.theme,result.scene):'classic',context+': actual app routing resolves theme preferences and disabled 3D');
      const native=palettes[result.effectiveScene],isLight=result.theme==='light';
      if(result.hints)for(const hint of result.hints) {
        check.equal(hint.idle,'none',context+': idle '+hint.name+' hint stays hidden');
        check.deepEqual(hint.focus,{documentFocused:true,originFocused:true,originVisible:true,targetFocused:true,visible:true},context+': native editable focus transfers to '+hint.name);
        check.equal(hint.focusVisible,true,context+': '+hint.name+' is measured under real keyboard focus');
        check.equal(hint.focused,isLight?'block':'none',context+': focused '+hint.name+' hint is immediate only in light');
        check.equal(hint.afterBlur,'none',context+': unfocused '+hint.name+' hint stays hidden');
        check.equal(hint.text,hint.label,context+': '+hint.name+' hint and accessible label describe the same action');
        check.equal(hint.hidden,true);check.equal(hint.ariaHidden,'true');
        if(isLight){check.ok(hint.withinStage,context+': '+hint.name+' hint fits inside the stage');check.ok(hint.contrast>=4.5,context+': '+hint.name+' hint meets 4.5:1');}
      }
      check.equal(result.hud.glyphFilter,'brightness(0) invert(1)',context+': native HUD glyph atlas remains white');
      if(isLight) {
        check.equal(result.hud.normal,light.slate,context+': light HUD uses translucent slate');
        check.equal(result.hud.color,light.cream);check.equal(result.hud.border,light.hudEdge);
        check.equal(result.hud.latched,light.latched);check.equal(result.hud.latchedColor,light.white);check.equal(result.hud.latchedBorder,light.latchedEdge);
        check.equal(result.hud.speed,light.latched);check.equal(result.hud.speedColor,light.white);
        check.equal(result.hud.badge,light.slate);check.equal(result.hud.badgeColor,light.cream);
        check.ok(result.hud.normalContrast>=4.5,context+': light normal text meets 4.5:1');
        check.ok(result.hud.latchedContrast>=4.5,context+': actual latched text meets 4.5:1');
        check.ok(result.hud.normalGlyphContrast>=3,context+': light normal icon meets 3:1');
        check.ok(result.hud.latchedGlyphContrast>=3,context+': light latched icon meets 3:1');
        check.equal(result.reader.background,light.reader,context+': light reader uses translucent deep slate');
        check.equal(result.reader.border,light.readerEdge);
        check.equal(result.reader.backdrop,'none',context+': scaled reader avoids oversized backdrop compositor rectangles');
        check.ok(!result.reader.shadow.includes('inset'),context+': the reader uses one rim rather than duplicate nested frames');
        if(!['field','field-select'].includes(result.mode)) {
          check.equal(result.backdrop,'none',context+': scaled popup uses one translucent surface');
          check.equal(result.framePseudo,'none',context+': popup has one fine frame rather than an extra frame surface');
          check.ok(!result.frameShadow.includes('inset'),context+': the popup uses one rim rather than duplicate nested frames');
        }
        for(const key of ['color','heading','description'])check.equal(result.reader[key],light.cream,context+': light reader retains readable cream text');
      } else {
        checkGlass(result.hud.pixels.normal,native.raised,.56,context+': classic HUD');
        check.equal(result.hud.color,'rgb(255, 255, 255)');check.equal(result.hud.latchedColor,'rgb(255, 255, 255)');
        check.equal(result.hud.border,native.edge);check.equal(result.hud.latchedBorder,native.accent);
        checkGlass(result.hud.pixels.latched,native.action,.64,context+': classic latched HUD');
        checkGlass(result.hud.pixels.speed,native.action,.64,context+': classic speed HUD');check.equal(result.hud.speedColor,'rgb(255, 255, 255)');
        checkGlass(result.hud.pixels.badge,native.panel,.64,context+': classic HUD badge');check.equal(result.hud.badgeColor,'rgb(255, 255, 255)');
        check.ok(result.hud.normalContrast>=7,context+': classic normal text/glyph retains 7:1');
        check.ok(result.hud.latchedContrast>=7,context+': classic latched text/glyph retains 7:1');
        checkGlass(result.reader.pixels,native.panel,.70,context+': classic reader');
        check.equal(result.reader.border,native.readerEdge,context+': classic reader retains native scene frame');
        for(const key of ['color','heading','description'])check.equal(result.reader[key],'rgb(225, 221, 210)',context+': classic StyleDescription retains FightUI.Foreground');
      }
      // Mac intentionally preserves Color.red/cyan/white rather than tinting
      // changed stats to the scene or adding a separate reading band.
      check.equal(result.reader.equal,'rgb(255, 255, 255)');check.equal(result.reader.up,'rgb(0, 255, 255)');check.equal(result.reader.down,'rgb(255, 0, 0)');
      check.equal(result.opacity,'1',context+': text and cards are never faded with the whole window');
      check.equal(result.panelColor,result.expectedText,context+': popup text does not inherit the menu theme');
      if(result.heading)check.equal(result.heading,result.expectedHeading,context+': heading follows the scene');
      if(isLight) {
        check.equal(result.expectedText,light.cream);check.equal(result.expectedHeading,light.heading);
        check.equal(result.expectedPrimary,light.heading);check.equal(result.expectedAccent,light.gold);
        if(result.button)check.equal(result.button,['selection','position','phase','field-select','field'].includes(result.mode)?light.cream:light.ink,context+': light operations use ink on cream; native card/phase/field controls use cream');
        if(result.primary)check.equal(result.primary,result.mode==='field-select'?light.cream:light.heading,context+': light confirmation text follows its dark material');
        if(!['field','field-select'].includes(result.mode))check.equal(result.panelBackground,result.mode==='ai'?light.aiPanel:light.panel,context+': light window uses its translucent reading or picker surface');
        if(['context','zone','ai','options','yes-no'].includes(result.mode))check.equal(result.buttonBackground,light.raised,context+': regular light actions use warm cream');
        if(result.mode==='field')check.equal(result.buttonBackground,light.field,context+': field return uses deep slate');
        if(result.mode==='field-select') {
          check.equal(result.buttonBackground,light.field);check.equal(result.primaryBackground,light.fieldDecide);
        } else if(result.primary)check.equal(result.primaryBackground,light.action,context+': light confirmation uses translucent slate');
        if(result.mode==='phase') {
          check.equal(result.phaseCaption,light.cream,context+': phase caption remains readable outside the disc');
          check.equal(result.buttonImage,'radial-gradient(circle at 50% 35%, rgba(86, 96, 119, 0.64), rgba(52, 63, 83, 0.56))',context+': phase disc retains translucent scene material');
          check.ok(result.phaseGlyphContrast>=3,context+': phase glyph meets 3:1 against both gradient endpoints');
        }
      } else {
        if(result.button)check.equal(result.button,result.mode==='field'?result.expectedHeading:result.expectedText,context+': classic operation/phase text follows scene palette');
        if(result.primary&&result.mode!=='field-select')check.equal(result.primary,result.expectedPrimary,context+': classic confirmation text follows scene palette');
      }
      if(result.status)check.equal(result.status,result.expectedText,context+': AI reading status follows the scene');
      for(const name of ['glyph','summary'])if(result[name])check.equal(result[name],result.expectedAccent,context+': '+name+' follows the scene');
      if(!['field','field-select'].includes(result.mode))check.ok(Math.abs(result.panelAlpha-(isLight ? (result.mode==='ai' ? .58 : .22) : .28))<.005,context+': prompt material keeps the field visible');
      if(['field','field-select'].includes(result.mode))check.equal(result.panelAlpha,0,context+': field container stays transparent');
      if(result.primary)check.ok(Math.abs(result.primaryAlpha-(isLight ? .64 : .8))<.005,context+': confirmation material has theme-specific opacity');
      if(['context','zone','ai','options','yes-no','field'].includes(result.mode))check.ok(Math.abs(result.buttonAlpha-(isLight ? (result.mode==='field' ? .56 : .82) : .72))<.005,context+': operation material has theme-specific opacity');
      if(isLight&&result.mode==='field-select')check.ok(Math.abs(result.buttonAlpha-.56)<.005,context+': light fixed field control reveals the battlefield');
      if(isLight&&['selection','position'].includes(result.mode))check.equal(result.buttonAlpha,0,context+': native card artwork is never covered by a button plate');
      if(result.mode==='selection') {
        if(isLight) {
          check.equal(result.headingMetrics.size,'20px');check.equal(result.headingMetrics.weight,'500');
          check.ok(result.headingMetrics.height<=28.1,context+': the real chain question fits on one readable line');
        }
        check.ok(result.medallion,context+': the original native location emblem remains present');
        check.ok(Math.abs(result.medallion.width-(isLight?36:80))<.1,context+': location emblem width');
        check.ok(Math.abs(result.medallion.height-(isLight?36:40))<.1,context+': location emblem height');
        check.equal(result.medallion.radius,isLight?'50%':'0px',context+': only light turns the gray native head into a medallion');
        check.ok(Math.abs(result.medallion.location.width-(isLight?22:30))<.1,context+': original location artwork remains inside the medallion');
        check.deepEqual(result.chain,{text:'2',color:'rgb(255, 255, 255)'},context+': native picker chain number is retained');check.equal(result.order,'1',context+': native ordered-choice number is retained');
        const n=result.numeric,isClassic=result.effectiveScene==='classic',close=(actual,expected,message)=>check.ok(Math.abs(actual-expected)<.1,context+': '+message);
        close(n.chain.width,120,'native chain ring width');close(n.chain.height,120,'native chain ring height');check.equal(n.chain.size,'40px');
        check.match(n.order.font,/FightClientBody/);check.equal(n.order.weight,'400');check.equal(n.order.size,'25px');close(n.order.width,50,'native order badge width');close(n.order.height,50,'native order badge height');
        if(isClassic) {
          check.equal(n.order.color,'rgb(255, 255, 255)');check.match(n.orderImage,/orderBase\.png/);check.equal(n.orderMask,'none');
          for(const [key,left,top,width,height] of [['level',30,130,80,30],['levelIcon',0,130,30,30],['pendulum',30,100,80,30],['pendulumIcon',0,100,30,30],['back',0,0,110,160],['tuner',80,130,30,30]]) {
            close(n[key].left,left,key+' native card x');close(n[key].top,top,key+' native card y');close(n[key].width,width,key+' native width');close(n[key].height,height,key+' native height');
          }
          for(const key of ['level','pendulum']) {check.equal(n[key].size,'28px');check.match(n[key].font,/FightClientLP/);check.equal(n[key].weight,'400');check.equal(n[key].color,'rgb(255, 255, 255)');}
        } else {
          check.equal(n.order.color,isLight?light.ink:result.expectedPrimary);check.match(n.orderMask,/orderBase\.png/);
          for(const key of ['level','pendulum']) {check.equal(n[key].size,'14px');check.match(n[key].font,/FightClientLP/);}
          close(n.levelIcon.width,16,'integrated icon width');close(n.levelIcon.height,18,'integrated icon height');close(n.back.width,16.5,'integrated face-down footer');close(n.tuner.width,18,'integrated tuner footer');
        }
      }
    }
    const contrasts=Object.keys(palettes).map(scene=>{
      const value=results.find(result=>result.theme==='classic'&&result.effectiveScene===scene);
      return `${scene}: HUD ${value.hud.normalContrast.toFixed(2)}/${value.hud.latchedContrast.toFixed(2)}, reader white/cyan/red ${['equal','up','down'].map(state=>value.reader[state+'Contrast'].toFixed(2)).join('/')}`;
    });
    const adventure=results.find(result=>result.theme==='light');
    t.diagnostic('Classic scene contrast ratios — '+contrasts.join('; '));
    t.diagnostic('Light adventure contrast ratios — HUD text '+adventure.hud.normalContrast.toFixed(2)+'/'+adventure.hud.latchedContrast.toFixed(2)+', white glyphs '+adventure.hud.normalGlyphContrast.toFixed(2)+'/'+adventure.hud.latchedGlyphContrast.toFixed(2)+', reader white/cyan/red '+['equal','up','down'].map(state=>adventure.reader[state+'Contrast'].toFixed(2)).join('/'));
    const groups=new Map();
    for(const {context,error} of failures) {
      const message=error.message.split('\n')[0].replace(context+': ',''),
        key=JSON.stringify([message,error.actual,error.expected]),group=groups.get(key)||{message,actual:error.actual,expected:error.expected,contexts:[]};
      group.contexts.push(context);groups.set(key,group);
    }
    assert.equal(failures.length,0,[...groups.values()].map(group=>
      `${group.message}: expected ${JSON.stringify(group.expected)}, actual ${JSON.stringify(group.actual)}; ${group.contexts.length} scenario(s): ${group.contexts.slice(0,4).join(', ')}${group.contexts.length>4?', …':''}`
    ).join('\n'));
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});
