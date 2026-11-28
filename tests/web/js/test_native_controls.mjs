import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeChainAutoResponse,normalizeChainTiming,nextChainTiming,renderNativeDuelControls,bindNativeDuelControls,nativeHudLayout,createDuelGuideState,renderNativeDuelGuide} from '../../../clients/web/duel-controls.js';

test('independent Core HUD height scaling preserves native LP, controls and guide size at Retina',()=>{
  const geometry=nativeHudLayout(2560,1606.22568),outerScale=2056/2560,cssScale=geometry.scale*outerScale;
  assert.ok(Math.abs(cssScale-1290/1080)<.000001);
  assert.ok(Math.abs(geometry.plateWidth*cssScale-363.111111)<.00001);
  assert.ok(Math.abs(geometry.buttonSize*cssScale-76.444444)<.00001);
  assert.equal(geometry.guideWidth,350);assert.ok(Math.abs(350*cssScale-418.055556)<.00001);
  const props=new Map(),host={clientWidth:2560,clientHeight:1606.22568,style:{setProperty:(key,value)=>props.set(key,value)},querySelector:()=>null};
  const controls=bindNativeDuelControls(host);assert.equal(Number(props.get('--duel-hud-scale')),geometry.scale);controls.dispose();
});

test('practice guide starts expanded and preserves only the same room and deck reading state',()=>{
  const deck={id:'blue',name:'青眼',steps:[{title:'检索',text:'发动效果',card_codes:[1]}]},state=createDuelGuideState(deck,'account:room');
  assert.equal(state.collapsed,false);assert.equal(state.page,0);
  const html=renderNativeDuelGuide(deck,state,{cardName:()=>'<原始卡名>'});
  assert.match(html,/data-guide-reader/);assert.match(html,/data-user-content>&lt;原始卡名&gt;/);assert.match(html,/上一步/);
  state.page=1;state.collapsed=true;state.readingPositions[0]=.7;
  assert.equal(createDuelGuideState(deck,'account:room',state),state);
  assert.deepEqual(createDuelGuideState(deck,'account:other',state),{roomId:'account:other',deckId:'blue',page:0,collapsed:false,readingPositions:{}});
  assert.equal(createDuelGuideState(null,'room',state),null);
  const controls=renderNativeDuelControls({academy:true});assert.doesNotMatch(controls,/native-duel-aux|data-duel-guide/);
  assert.equal([...controls.matchAll(/data-duel-control=/g)].length,5);
});

test('guide next, collapse, reopen and return restore each chapter reader and disposal blocks stale clicks',()=>{
  const classes=new Set(),listeners=new Map(),deck={id:'blue',name:'青眼',steps:[{title:'检索',text:'第一步',card_codes:[1]},{title:'展开',text:'第二步',card_codes:[2]}]},state=createDuelGuideState(deck,'room');
  let nodes=[],focused,fullPage;
  const panel={classList:{toggle(key,on){if(on)classes.add(key);else classes.delete(key);},contains:key=>classes.has(key)},contains:node=>nodes.includes(node),addEventListener:(type,fn)=>listeners.set(type,fn),removeEventListener:type=>listeners.delete(type),
    querySelector(selector){return nodes.find(node=>selector.slice(1,-1) in node.attributes)||null;},
    set innerHTML(html){nodes=[];for(const token of html.match(/<[^>]+>/g)||[]){const match=token.match(/^<(button|div)\b([^>]*)>/);if(!match)continue;const attributes={},dataset={};for(const attr of match[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)){attributes[attr[1]]=attr[2]||'';if(attr[1].startsWith('data-'))dataset[attr[1].slice(5).replace(/-([a-z])/g,(_,letter)=>letter.toUpperCase())]=attr[2]||'';}if(match[1]==='button'||'data-guide-reader' in attributes){const node={attributes,dataset,disabled:'disabled' in attributes,scrollTop:0,scrollHeight:1000,clientHeight:230,closest:selector=>selector==='button'&&match[1]==='button'?node:null,focus:()=>{focused=node;}};nodes.push(node);}}}}
  panel.innerHTML=renderNativeDuelGuide(deck,state);
  const host={querySelector:selector=>selector==='[data-duel-guide-panel]'?panel:null},controls=bindNativeDuelControls(host),options={deck,state,onFullTutorial:(_deck,page)=>{fullPage=page;}};
  controls.setGuide(options);
  const click=key=>{const node=panel.querySelector(`[${key}]`);assert.ok(node);listeners.get('click')({target:node});};
  panel.querySelector('[data-guide-reader]').scrollTop=400;click('data-guide-next');
  assert.equal(state.page,1);assert.equal(panel.querySelector('[data-guide-reader]').scrollTop,0);assert.ok('data-guide-next' in focused.attributes);
  panel.querySelector('[data-guide-reader]').scrollTop=300;click('data-guide-toggle');assert.equal(state.collapsed,true);
  state.collapsed=false;controls.setGuide(options);assert.equal(panel.querySelector('[data-guide-reader]').scrollTop,300);
  click('data-guide-next');assert.equal(state.page,2);click('data-guide-previous');assert.equal(state.page,1);assert.equal(panel.querySelector('[data-guide-reader]').scrollTop,300);
  click('data-guide-full');assert.equal(fullPage,1);
  const stale=listeners.get('click'),next=panel.querySelector('[data-guide-next]');controls.dispose();assert.equal(listeners.size,0);stale({target:next});assert.equal(state.page,1);
});

test('native response modes preserve forced effects and use only the current engine pass candidate',()=>{
  const prompt={kind:16,id:'room:17',special_count:0,forced:false,actions:[{id:'activate-73',kind:'activate'},{id:'pass-74',kind:'pass'}]};
  assert.deepEqual(nativeChainAutoResponse(prompt,'smart').ids,['pass-74']);
  assert.equal(nativeChainAutoResponse({...prompt,special_count:1},'smart'),null);
  assert.equal(nativeChainAutoResponse(prompt,'all'),null);
  assert.deepEqual(nativeChainAutoResponse({...prompt,special_count:1},'no').ids,['pass-74']);
  assert.equal(nativeChainAutoResponse({...prompt,forced:true},'no'),null);
  assert.equal(nativeChainAutoResponse({...prompt,actions:[{id:'0',kind:'activate',forced:true}]},'no'),null);
  assert.equal(nativeChainAutoResponse({...prompt,kind:12},'no'),null);
});

test('mandatory native chain effects keep their confirmation in every timing mode',()=>{
  for(const mode of ['no','smart','all']) {
    const required={id:'mandatory',kind:'activate',forced:true};
    for(const actions of [[required],[required,{id:'other',kind:'activate'}],
      [required,{id:'stale-pass',kind:'pass'}]])
      assert.equal(nativeChainAutoResponse({kind:16,special_count:0,forced:false,actions},mode),null,
        'a per-effect mandatory flag cannot be skipped even when global metadata or pass controls are stale');
  }
});

test('empty native chain windows resend the engine pass in every response mode',()=>{
  for(const mode of ['no','smart','all'])for(const special_count of [0,1]) {
    const prompt={kind:16,special_count,forced:false,actions:[{id:'native-pass',kind:'pass'}]};
    assert.deepEqual(nativeChainAutoResponse(prompt,mode).ids,['native-pass']);
    assert.equal(nativeChainAutoResponse({...prompt,forced:true},mode),null);
    assert.equal(nativeChainAutoResponse({...prompt,actions:[]},mode),null);
  }
});

test('authored five slots and replay speed group remain distinct, and original timing enum cycles correctly',()=>{
  assert.deepEqual([2,0,1].map(normalizeChainTiming),['smart','no','all']);
  assert.equal(nextChainTiming('smart'),'no');assert.equal(nextChainTiming('no'),'all');assert.equal(nextChainTiming('all'),'smart');
  const duel=renderNativeDuelControls({effectCount:3});
  assert.deepEqual([...duel.matchAll(/data-duel-control="([^"]+)"/g)].map(match=>match[1]),['settings','log','effects','info','timing']);
  const labels=[...duel.matchAll(/<button[^>]+aria-label="([^"]+)"[\s\S]*?<span class="native-hud-tooltip" aria-hidden="true" hidden>([\s\S]*?)<\/span><\/button>/g)];
  assert.equal(labels.length,5,'each native HUD slot has an inert immediate-tooltip fallback');
  assert.ok(labels.every(([,accessible,visual])=>accessible===visual),'visual hints retain the same accessible action label');
  assert.match(duel,/native-hud-badge">3/);assert.doesNotMatch(duel,/native-duel-speed/);
  const replay=renderNativeDuelControls({condition:'Replay',paused:true});
  assert.doesNotMatch(replay,/data-duel-timing/);assert.match(replay,/native-duel-speed/);assert.match(replay,/data-glyph="8"/);
  const practice=renderNativeDuelControls({condition:'Duel',speedControls:true});assert.match(practice,/data-duel-timing/);assert.match(practice,/native-duel-speed/);assert.match(practice,/暂停演出/);
});

test('pause and acceleration controls refresh glyph, visual hint, accessible state and dispose their callbacks',()=>{
  const node=()=>({dataset:{},style:{setProperty(key,value){this[key]=value;}},listeners:new Map(),classes:new Set(),classList:{toggle(key,on){on?this.owner.classes.add(key):this.owner.classes.delete(key);}},addEventListener(type,fn){this.listeners.set(type,fn);},removeEventListener(type,fn){if(this.listeners.get(type)===fn)this.listeners.delete(type);},setAttribute(key,value){this[key]=value;},querySelector(selector){return selector==='.native-hud-tooltip'?this.tooltip:selector==='.native-hud-glyph'?this.symbol:null;}});
  const playback=node(),speed=node();for(const button of[playback,speed]){button.classList.owner=button;button.symbol=node();button.tooltip={textContent:''};}
  let paused=0,accelerated=0;const host={querySelector:selector=>({'[data-duel-playback]':playback,'[data-duel-speed]':speed})[selector]||null};
  const controls=bindNativeDuelControls(host,{onPlayback:()=>paused++,onSpeed:()=>accelerated++});
  playback.listeners.get('click')({});speed.listeners.get('click')({});assert.equal(paused,1);assert.equal(accelerated,1);
  controls.update({paused:true,accelerated:true});assert.equal(playback.dataset.glyph,'8');assert.equal(playback.title,'继续演出');assert.equal(playback['aria-pressed'],'true');assert.equal(speed.title,'正常速度');assert.equal(speed['aria-label'],'正常速度');assert.equal(speed.dataset.glyph,'10');assert.ok(speed.classes.has('latched'));assert.equal(speed.symbol.style['--glyph-y'],'2');
  assert.equal(playback.tooltip.textContent,playback['aria-label']);assert.equal(speed.tooltip.textContent,speed['aria-label']);
  controls.update({paused:false,accelerated:false});assert.equal(playback.title,'暂停演出');assert.equal(speed.title,'加速演出');assert.equal(speed['aria-pressed'],'false');assert.ok(!speed.classes.has('latched'));
  assert.equal(playback.tooltip.textContent,playback['aria-label']);assert.equal(speed.tooltip.textContent,speed['aria-label']);
  controls.dispose();assert.equal(playback.listeners.size,0);assert.equal(speed.listeners.size,0);controls.update({paused:true});assert.equal(playback.title,'暂停演出');
});

test('cycling and restoring chain timing refreshes the immediate hint and preserves engine modes',()=>{
  const listeners=new Map(),symbol={style:{setProperty(){}}},tooltip={textContent:''},group={dataset:{}},node={dataset:{},classList:{toggle(){}},addEventListener:(type,callback)=>listeners.set(type,callback),removeEventListener:type=>listeners.delete(type),setAttribute(key,value){this[key]=value;},querySelector:selector=>selector==='.native-hud-tooltip'?tooltip:symbol,closest:()=>group},modes=[];
  const controls=bindNativeDuelControls({querySelector:selector=>selector==='[data-duel-timing]'?node:null},{onTiming:mode=>modes.push(mode)});
  for(const mode of ['no','all','smart']) {
    listeners.get('click')();assert.equal(controls.chainTiming,mode);assert.equal(group.dataset.chainMode,mode);
    assert.equal(tooltip.textContent,node['aria-label']);assert.equal(tooltip.textContent,node.title);
    assert.match(tooltip.textContent,/单击切换响应方式/);
  }
  assert.deepEqual(modes,['no','all','smart']);controls.update({chainTiming:'all'});assert.equal(node['aria-pressed'],'true');assert.equal(tooltip.textContent,node['aria-label']);
  controls.dispose();assert.equal(listeners.size,0);
});

test('press-and-hold information releases on lost focus and disposing controls removes input listeners',()=>{
  const node=()=>({listeners:new Map(),classList:{toggle(){}},addEventListener(type,fn){this.listeners.set(type,fn);},removeEventListener(type,fn){if(this.listeners.get(type)===fn)this.listeners.delete(type);},setPointerCapture(){}}), info=node(),win=node(),states=[];
  const host={querySelector(selector){return selector==='[data-duel-info]'?info:null;},ownerDocument:{defaultView:win}};
  const controls=bindNativeDuelControls(host,{onInfo:value=>states.push(value)});
  info.listeners.get('pointerdown')({button:0,pointerId:1,preventDefault(){}});
  win.listeners.get('blur')();
  info.listeners.get('keydown')({key:' ',preventDefault(){}});
  controls.dispose();controls.dispose();
  assert.deepEqual(states,[true,false,true,false]);assert.equal(info.listeners.size,0);assert.equal(win.listeners.size,0);
});
