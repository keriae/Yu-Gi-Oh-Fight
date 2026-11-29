/** FightDuelHudComposition / OcgCoreUI response controls. */
import { nativeDuelForcedChain } from './duel-ui.js';
const TIMINGS = ['no', 'all', 'smart'];
const TIMING_LABELS = {no:'关闭', all:'始终确认', smart:'自动'};
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

export function setNativeDuelControlLabel(node, label) {
  if (!node) return;
  node.title = label;
  node.setAttribute('aria-label', label);
  const tooltip = node.querySelector('.native-hud-tooltip');
  if (tooltip) tooltip.textContent = label;
}

/** OcgCore's bundled UI canvas uses 1920x1080, MatchHeight=1. Its units
 * differ from the menu canvas, so multiply once before the shared stage scale. */
export function nativeHudLayout(stageWidth, stageHeight) {
  const scale = Math.max(.01, Number(stageHeight) / 1080 || 1), width = Number(stageWidth) / scale || 1920;
  return {scale, canvasWidth:width, guideWidth:Math.min(Math.max(300,Math.min(350,width*.25)),Math.max(0,width-40)),
    guideTop:170, guideHeight:500, plateWidth:304, plateHeight:100, buttonSize:64, buttonSpacing:72};
}

export function createDuelGuideState(deck, roomId, previous) {
  if (!deck) return null;
  if (previous?.roomId === roomId && previous.deckId === deck.id) return previous;
  return {roomId,deckId:deck.id,page:0,collapsed:false,readingPositions:{}};
}
function guideChapter(deck, state) {
  const steps=deck.steps || [], page=Math.max(0,Math.min(steps.length,Number(state?.page)||0)), step=steps[page];
  return {page,count:steps.length,counter:step?`${String(page+1).padStart(2,'0')} / ${String(steps.length).padStart(2,'0')}`:'终场',
    title:step?.title || '终场与注意事项', codes:step?.card_codes || deck.end_board?.codes || [],
    text:step?.text || (step ? '此步骤暂未提供文字说明，可查看涉及卡片或打开完整教程。' :
      [deck.end_board?.text || '完成展开路线后，可结合终场卡片检查场面。',...(deck.cautions || [])].join('\n\n'))};
}
function guideContents(deck,state,{cardName=code=>String(code)}={}) {
  const chapter=guideChapter(deck,state), names=chapter.codes.map(code=>cardName(code) || String(code));
  return `<header><strong>分步指导</strong><span>${escapeHTML(chapter.counter)}</span><button type="button" data-guide-toggle>${state.collapsed?'展开':'收起'}</button></header><p class="native-guide-mode">固定起手练习 · 手动阅读</p><p class="native-guide-reading">${chapter.page<chapter.count?`阅读步骤 ${chapter.counter}`:'阅读终场'}</p><div class="native-guide-body" ${state.collapsed?'hidden':''}><p class="native-guide-deck" data-user-content>${escapeHTML(deck.name)}</p><h3 data-user-content>${escapeHTML(chapter.title)}</h3><div class="native-guide-instructions" data-guide-reader><p data-user-content>${escapeHTML(chapter.text)}</p>${names.length?`<small>${chapter.page<chapter.count?'涉及卡片':'终场卡片'} · ${names.length} 张</small><p class="native-guide-cards" data-user-content>${escapeHTML(names.join('、'))}</p>`:''}</div><footer><button type="button" data-guide-previous ${chapter.page===0?'disabled':''}>上一步</button><button type="button" data-guide-next ${chapter.page===chapter.count?'disabled':''}>下一步</button><button type="button" data-guide-full>完整教程</button></footer></div>`;
}
export function renderNativeDuelGuide(deck,state,helpers={}) {
  return deck&&state?`<aside class="native-duel-guide${state.collapsed?' collapsed':''}" data-duel-guide-panel aria-label="分步指导">${guideContents(deck,state,helpers)}</aside>`:'';
}
function bindNativeDuelGuide(host,options) {
  const panel=host.querySelector('[data-duel-guide-panel]');
  if(!panel)return null;
  let current=options,disposed=false,signature='',paintedPage=options.state.page;
  const capture=()=>{
    const reader=panel.querySelector('[data-guide-reader]'),state=current.state;
    if(reader&&!panel.classList.contains('collapsed')){const range=reader.scrollHeight-reader.clientHeight;state.readingPositions[paintedPage]=range>0?reader.scrollTop/range:0;}
  };
  const paint=(focusKey)=>{
    if(disposed)return;
    panel.innerHTML=guideContents(current.deck,current.state,current);
    paintedPage=current.state.page;
    panel.classList.toggle('collapsed',current.state.collapsed);
    const reader=panel.querySelector('[data-guide-reader]');
    if(reader&&!current.state.collapsed)reader.scrollTop=(current.state.readingPositions[current.state.page]||0)*Math.max(0,reader.scrollHeight-reader.clientHeight);
    const focus=focusKey&&panel.querySelector(`[${focusKey}]`);if(focus&&!focus.disabled)focus.focus?.({preventScroll:true});
    signature=JSON.stringify([current.state.page,current.state.collapsed,guideChapter(current.deck,current.state).codes.map(code=>current.cardName?.(code)||String(code))]);
    current.onRender?.();
  };
  const click=event=>{
    if(disposed)return;
    const button=event.target.closest?.('button');if(!button||!panel.contains(button)||button.disabled)return;
    const d=button.dataset,state=current.state,chapter=guideChapter(current.deck,state);capture();
    if('guideToggle' in d){state.collapsed=!state.collapsed;paint('data-guide-toggle');}
    else if('guidePrevious' in d){state.page=Math.max(0,chapter.page-1);paint('data-guide-previous');}
    else if('guideNext' in d){state.page=Math.min(chapter.count,chapter.page+1);paint('data-guide-next');}
    else if('guideFull' in d)current.onFullTutorial?.(current.deck,state.page);
  };
  panel.addEventListener('click',click);
  return {update(next){
    if(disposed)return;
    const changed=next.state!==current.state||next.deck!==current.deck;
    capture();current=next;
    const nextSignature=JSON.stringify([current.state.page,current.state.collapsed,guideChapter(current.deck,current.state).codes.map(code=>current.cardName?.(code)||String(code))]);
    if(changed||nextSignature!==signature)paint();
  },dispose(){if(disposed)return;capture();disposed=true;panel.removeEventListener('click',click);}};
}

export function normalizeChainTiming(value='smart') {
  if(Number.isInteger(value))return TIMINGS[value]||'smart';
  const key=String(value).toLowerCase();
  return ({off:'no',auto:'smart',on:'all',always:'all'})[key]|| (TIMINGS.includes(key)?key:'smart');
}
export function nextChainTiming(value) {
  return TIMINGS[(TIMINGS.indexOf(normalizeChainTiming(value))+1)%TIMINGS.length];
}

/** Return only a real engine-issued pass action, respecting forced chains. */
export function nativeChainAutoResponse(prompt, timing='smart') {
  if(Number(prompt?.kind)!==16)return null;
  const actions=prompt.actions||[], pass=actions.find(action=>action.kind==='pass'),
    forced=nativeDuelForcedChain(prompt),
    special=prompt.special_count,
    mode=normalizeChainTiming(timing);
  if(forced||!pass)return null;
  // DuelMessage's empty-card handleFlag (-1/0) always calls OnResend,
  // including All and a nonzero special count: there is no effect to choose.
  if(!actions.some(action=>action.kind==='activate'))return {ids:[String(pass.id)],reason:'当前没有可发动的连锁效果'};
  if(mode==='no'||(mode==='smart'&&Number.isInteger(special)&&special===0))
    return {ids:[String(pass.id)],reason:mode==='no'?'关闭连锁响应':'自动跳过非关键时点'};
  return null;
}

export function renderNativeDuelControls({chainTiming='smart',logOpen=false,effectsOpen=false,effectCount=0,condition='Duel',speedControls=condition!=='Duel',paused=false,accelerated=false}={}) {
  const timing=normalizeChainTiming(chainTiming);
  const button=(name,glyph,label,{active=false,badge=''}={})=>`<button type="button" data-duel-control="${name}" data-duel-${name} data-glyph="${glyph}" class="native-hud-button${active?' latched':''}" aria-label="${escapeHTML(label)}" title="${escapeHTML(label)}" ${['log','effects','timing','playback','speed'].includes(name)?`aria-pressed="${active}"`:''}><span class="native-hud-glyph" aria-hidden="true" style="--glyph-x:${glyph%4};--glyph-y:${Math.floor(glyph/4)}"></span>${badge?`<span class="native-hud-badge">${escapeHTML(badge)}</span>`:''}<span class="native-hud-tooltip" aria-hidden="true" hidden>${escapeHTML(label)}</span></button>`;
  const main=button('settings',0,'对局设置')+button('log',logOpen?11:1,logOpen?'收起对局日志':'查看对局日志',{active:logOpen})+button('effects',3,'查看已附加效果',{active:effectsOpen,badge:effectCount>0?effectCount:''})+button('info',2,'按住查看对局信息')+(condition==='Duel'?button('timing',timing==='no'?4:timing==='smart'?5:6,`连锁响应：${TIMING_LABELS[timing]}\n单击切换响应方式`,{active:timing==='all'}):'');
  const caption=condition==='Replay'?'回放':'演出',speed=!speedControls?'':`<div class="native-duel-speed">${button('playback',paused?8:7,paused?`继续${caption}`:`暂停${caption}`,{active:paused})}${button('speed',accelerated?10:9,accelerated?'正常速度':`加速${caption}`,{active:accelerated})}</div>`;
  return `<div class="native-duel-controls native-composed-controls" data-chain-mode="${timing}">${main}</div>${speed}`;
}

/** Bind once per host, dispose before replacing the duel DOM. Existing root
 * handlers may own settings/log; omit their callbacks to avoid double actions.
 */
export function bindNativeDuelControls(host,{chainTiming='smart',condition='Duel',onTiming,onSettings,onLog,onEffects,onInfo,onPlayback,onSpeed}={}) {
  let timing=normalizeChainTiming(chainTiming), disposed=false, infoHeld=false,guideController;
  const removers=[], info=host.querySelector('[data-duel-info]'), callbacks={settings:onSettings,log:onLog,effects:onEffects,playback:onPlayback,speed:onSpeed};
  const listen=(node,type,callback)=>{if(!node?.addEventListener)return;node.addEventListener(type,callback);removers.push(()=>node.removeEventListener(type,callback));};
  const layout=()=>{
    if(disposed||!host.style?.setProperty||!(host.clientHeight>0))return;
    const geometry=nativeHudLayout(host.clientWidth,host.clientHeight);
    host.style.setProperty('--duel-hud-scale',String(geometry.scale));
    host.style.setProperty('--duel-guide-width',`${geometry.guideWidth}px`);
  };
  layout();const resize=typeof ResizeObserver==='function'?new ResizeObserver(layout):null;resize?.observe(host);
  const setInfo=(value)=>{if(infoHeld===value)return;infoHeld=value;info?.classList.toggle('pressed',value);onInfo?.(value);};
  function refreshTiming(value) {
    timing=normalizeChainTiming(value);const node=host.querySelector('[data-duel-timing]');
    if(!node)return;
    const glyph=timing==='no'?4:timing==='smart'?5:6, symbol=node.querySelector('.native-hud-glyph'), label=`连锁响应：${TIMING_LABELS[timing]}\n单击切换响应方式`;
    node.dataset.glyph=String(glyph);setNativeDuelControlLabel(node,label);node.setAttribute('aria-pressed',String(timing==='all'));node.classList.toggle('latched',timing==='all');
    symbol?.style.setProperty('--glyph-x',String(glyph%4));symbol?.style.setProperty('--glyph-y',String(Math.floor(glyph/4)));
    const group=node.closest('.native-composed-controls');if(group)group.dataset.chainMode=timing;
  }
  function refreshPlayback({paused,accelerated}={}) {
    const caption=condition==='Replay'?'回放':'演出';
    for(const [name,value,glyph,label] of [
      ['playback',paused,paused?8:7,paused?`继续${caption}`:`暂停${caption}`],
      ['speed',accelerated,accelerated?10:9,accelerated?'正常速度':`加速${caption}`],
    ]) {
      if(value===undefined)continue;
      const node=host.querySelector(`[data-duel-${name}]`);if(!node)continue;
      const symbol=node.querySelector('.native-hud-glyph');node.dataset.glyph=String(glyph);setNativeDuelControlLabel(node,label);node.setAttribute('aria-pressed',String(!!value));node.classList.toggle('latched',!!value);
      symbol?.style.setProperty('--glyph-x',String(glyph%4));symbol?.style.setProperty('--glyph-y',String(Math.floor(glyph/4)));
    }
  }
  for(const [name,callback] of Object.entries(callbacks))if(callback)listen(host.querySelector(`[data-duel-${name}]`),'click',event=>callback(event));
  listen(host.querySelector('[data-duel-timing]'),'click',()=>{if(disposed)return;refreshTiming(nextChainTiming(timing));onTiming?.(timing);});
  listen(info,'pointerdown',event=>{if(event.button!==undefined&&event.button!==0)return;event.preventDefault();info.setPointerCapture?.(event.pointerId);setInfo(true);});
  for(const type of ['pointerup','pointercancel','lostpointercapture','blur'])listen(info,type,()=>setInfo(false));
  listen(info,'keydown',event=>{if(event.key===' '||event.key==='Enter'){event.preventDefault();setInfo(true);}});
  listen(info,'keyup',event=>{if(event.key===' '||event.key==='Enter'){event.preventDefault();setInfo(false);}});
  listen(host.ownerDocument?.defaultView,'blur',()=>setInfo(false));
  return {get chainTiming(){return timing;},setGuide(options){if(!options?.deck||!options.state){guideController?.dispose();guideController=null;return;}if(!guideController)guideController=bindNativeDuelGuide(host,options);guideController?.update(options);},update({chainTiming:next,paused,accelerated}={}){if(disposed)return;if(next!==undefined)refreshTiming(next);refreshPlayback({paused,accelerated});},dispose(){if(disposed)return;guideController?.dispose();resize?.disconnect();disposed=true;setInfo(false);removers.forEach(remove=>remove());}};
}
